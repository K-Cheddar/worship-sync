import assert from 'node:assert/strict';

export const assertNavigationTabIndicator = async (page, navigationName, selectedLabel) => {
  const navigation = page.getByRole('navigation', { name: navigationName });
  const selectedTab = navigation.getByRole('tab', { name: selectedLabel, exact: true });
  await page.waitForFunction(({ navigationName, selectedLabel }) => {
    const nav = [...document.querySelectorAll('nav')].find(element => element.getAttribute('aria-label') === navigationName);
    const tab = nav?.querySelector(`[role="tab"][aria-label="${selectedLabel}"]`) ||
      [...(nav?.querySelectorAll('[role="tab"]') || [])].find(element => element.textContent?.trim() === selectedLabel);
    return tab && getComputedStyle(tab, '::after').opacity === '1';
  }, { navigationName, selectedLabel });
  assert.equal(await selectedTab.getAttribute('aria-selected'), 'true', `${selectedLabel} should be selected`);

  const metrics = await navigation.evaluate(element => {
    const tabList = element.querySelector('[role="tablist"]');
    const tab = tabList?.querySelector('[role="tab"][aria-selected="true"]');
    const inactiveTab = tabList?.querySelector('[role="tab"][aria-selected="false"]');
    if (!tabList || !tab) return null;

    const indicator = getComputedStyle(tab, '::after');
    const tabListStyle = getComputedStyle(tabList);
    const tabBounds = tab.getBoundingClientRect();
    const stripBounds = tabList.getBoundingClientRect();
    const indicatorBottom = tabBounds.bottom - Number.parseFloat(indicator.bottom);
    const indicatorTop = indicatorBottom - Number.parseFloat(indicator.height);
    const colorCanvas = document.createElement('canvas');
    colorCanvas.width = 1;
    colorCanvas.height = 1;
    const colorContext = colorCanvas.getContext('2d');
    let isWhite = false;
    if (colorContext) {
      colorContext.fillStyle = getComputedStyle(tab).color;
      colorContext.fillRect(0, 0, 1, 1);
      const [red, green, blue, alpha] = colorContext.getImageData(0, 0, 1, 1).data;
      isWhite = red >= 254 && green >= 254 && blue >= 254 && alpha >= 254;
    }

    return {
      indicator: {
        content: indicator.content,
        position: indicator.position,
        bottom: indicator.bottom,
        left: tabBounds.left + Number.parseFloat(indicator.left),
        right: tabBounds.right - Number.parseFloat(indicator.right),
        top: indicatorTop,
        end: indicatorBottom,
        height: indicator.height,
        color: indicator.backgroundColor,
        radius: indicator.borderRadius,
        opacity: indicator.opacity,
      },
      inactiveBackground: inactiveTab ? getComputedStyle(inactiveTab).backgroundColor : null,
      strip: {
        left: stripBounds.left,
        right: stripBounds.right,
        top: stripBounds.top,
        bottom: stripBounds.bottom,
        height: stripBounds.height,
        cssHeight: tabListStyle.height,
        minHeight: tabListStyle.minHeight,
        clientHeight: tabList.clientHeight,
        overflowX: tabListStyle.overflowX,
        overflowY: tabListStyle.overflowY,
        borderBottom: Number.parseFloat(tabListStyle.borderBottomWidth),
      },
      tab: {
        left: tabBounds.left,
        right: tabBounds.right,
        top: tabBounds.top,
        height: tabBounds.height,
        cssHeight: getComputedStyle(tab).height,
        isWhite,
        weight: Math.round(Number.parseFloat(getComputedStyle(tab).fontWeight)),
      state: tab.getAttribute('data-state'),
      },
    };
  });

  assert(metrics, `${navigationName} should contain a selected tab`);
  assert.equal(metrics.indicator.content, '""');
  assert.equal(metrics.indicator.position, 'absolute');
  assert.equal(metrics.indicator.opacity, '1');
  assert.equal(metrics.indicator.bottom, '1px');
  assert.equal(metrics.indicator.height, '2px');
  assert.notEqual(metrics.indicator.color, 'rgba(0, 0, 0, 0)');
  assert.notEqual(metrics.indicator.radius, '0px');
  assert(metrics.tab.weight >= 600, `${selectedLabel} should retain semibold selected text: ${JSON.stringify(metrics)}`);
  assert(metrics.tab.isWhite, `${selectedLabel} should retain white selected text`);
  assert.equal(metrics.inactiveBackground, 'rgba(0, 0, 0, 0)');
  assert.equal(metrics.strip.overflowX, 'auto');
  assert.equal(metrics.strip.overflowY, 'hidden');
  assert(metrics.indicator.left >= metrics.strip.left, `${selectedLabel} indicator starts outside the visible strip`);
  assert(metrics.indicator.right <= metrics.strip.right, `${selectedLabel} indicator ends outside the visible strip`);
  assert(metrics.indicator.top >= metrics.strip.top, `${selectedLabel} indicator starts above the visible strip`);
  assert(metrics.indicator.end <= metrics.strip.bottom - metrics.strip.borderBottom + 0.1,
    `${selectedLabel} indicator ends inside the clipped border: ${JSON.stringify(metrics)}`);
  assert(metrics.tab.top >= metrics.strip.top - 0.1 && metrics.tab.top + metrics.tab.height <= metrics.strip.bottom + 0.1,
    `${selectedLabel} should fit within the tab strip: ${JSON.stringify(metrics)}`);
  assert(metrics.tab.left >= metrics.strip.left - 0.1 && metrics.tab.right <= metrics.strip.right + 0.1,
    `${selectedLabel} should remain visible in the scroll strip: ${JSON.stringify(metrics)}`);
};
