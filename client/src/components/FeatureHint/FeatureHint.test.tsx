import { useRef, useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import FeatureHint from "./FeatureHint";

const visibleAnchorLayout = () => jest.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(
  () => [{ width: 80, height: 44 } as DOMRect] as unknown as DOMRectList,
);

const HintHarness = ({
  eligible = true,
  side = "bottom",
  competingOverlay = false,
  onAcknowledge = jest.fn(),
}: {
  eligible?: boolean;
  side?: "top" | "right" | "bottom" | "left";
  competingOverlay?: boolean;
  onAcknowledge?: () => void;
}) => {
  const anchorRef = useRef<HTMLButtonElement>(null);
  const [customizationOpen, setCustomizationOpen] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const acknowledge = () => {
    onAcknowledge();
    setAcknowledged(true);
  };
  return (
    <>
      <FeatureHint
        featureId="home-customization-v1"
        anchorRef={anchorRef}
        anchor={(
          <button
            ref={anchorRef}
            type="button"
            onClick={() => {
              acknowledge();
              setCustomizationOpen(true);
            }}
          >
            Customize
          </button>
        )}
        title="Make it yours"
        description="Personalize the home screen."
        eligible={eligible && !acknowledged}
        open={eligible && !acknowledged}
        side={side}
        align="end"
        onAcknowledge={acknowledge}
      />
      {customizationOpen ? <div role="dialog">Customization opened</div> : null}
      {competingOverlay ? <div role="dialog" data-state="open">Another dialog</div> : null}
      <button type="button">Outside action</button>
    </>
  );
};

describe("FeatureHint", () => {
  let layoutSpy: jest.SpyInstance;

  beforeEach(() => {
    layoutSpy = visibleAnchorLayout();
  });

  afterEach(() => {
    layoutSpy.mockRestore();
  });

  it("shows only when eligible and leaves focus where it was", async () => {
    const { rerender } = render(<HintHarness eligible={false} />);
    expect(screen.queryByRole("group", { name: "Make it yours" })).not.toBeInTheDocument();
    rerender(<HintHarness />);

    expect(await screen.findByRole("group", { name: "Make it yours" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Got it" })).not.toHaveFocus();
  });

  it("waits while another overlay is open and appears after it closes", async () => {
    const { rerender } = render(<HintHarness competingOverlay />);
    expect(screen.queryByRole("group", { name: "Make it yours" })).not.toBeInTheDocument();

    rerender(<HintHarness />);

    expect(await screen.findByRole("group", { name: "Make it yours" })).toBeInTheDocument();
  });

  it("keeps the anchor button action working and dismisses the hint in the same click", async () => {
    const user = userEvent.setup();
    const onAcknowledge = jest.fn();
    render(<HintHarness onAcknowledge={onAcknowledge} />);

    expect(await screen.findByText("Personalize the home screen.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Customize" }));

    const customizationDialog = screen.getByRole("dialog");
    expect(customizationDialog).toHaveTextContent("Customization opened");
    expect(screen.queryByRole("group", { name: "Make it yours" })).not.toBeInTheDocument();
    expect(onAcknowledge).toHaveBeenCalled();
  });

  it.each([
    ["Got it", async (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole("button", { name: "Got it" }))],
    ["close button", async (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole("button", { name: "Dismiss feature hint" }))],
    ["Escape", async (user: ReturnType<typeof userEvent.setup>) => user.keyboard("{Escape}")],
    ["outside interaction", async (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole("button", { name: "Outside action" }))],
  ])("acknowledges and closes on %s", async (_label, dismiss) => {
    const user = userEvent.setup();
    const onAcknowledge = jest.fn();
    render(<HintHarness onAcknowledge={onAcknowledge} />);
    await screen.findByRole("group", { name: "Make it yours" });

    await dismiss(user);

    expect(screen.queryByRole("group", { name: "Make it yours" })).not.toBeInTheDocument();
    expect(onAcknowledge).toHaveBeenCalled();
  });

  it("constrains its width and supports explicit side and alignment", async () => {
    render(<HintHarness side="top" />);
    const hint = await screen.findByRole("group", { name: "Make it yours" });

    expect(hint).toHaveClass("w-[min(22rem,calc(100vw-3rem))]");
    expect(hint).toHaveAttribute("data-side", "top");
    expect(hint).toHaveAttribute("data-align", "end");
    expect(screen.getByRole("button", { name: "Got it" })).toHaveClass("min-h-[44px]");
    expect(screen.getByRole("button", { name: "Dismiss feature hint" })).toHaveClass("min-w-[44px]");
  });
});
