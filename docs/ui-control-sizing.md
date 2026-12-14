# Responsive control sizing

WorshipSync uses shared controls so ordinary actions stay dense on desktop and
remain easy to tap on phones.

The ordinary signed-in application toolbar is `AppToolbar`, shared by both
application page shells and pages that own their body layout. Keep its 48px
content row, adding only the device's top safe-area inset when present. Account
information stays in one compact
horizontal summary at desktop widths; routine controls render near 32px on
desktop and preserve at least 44px touch targets on narrow touch layouts. Keep
icons compact, align the menu, page identity, optional church mark, actions,
and account section on one row, and let long names and titles truncate without
creating horizontal overflow. Do not add page-specific toolbar sizing props.
Specialized editor, presentation, moderation, authentication, public viewer,
and physical display headers may keep their own layout when required by their
workflow.

- App-facing buttons, icon buttons, inputs, selects, search actions, and dropdown
  triggers use an explicit 32px desktop minimum and a 44px minimum below the
  `md` breakpoint. Use literal pixel utilities for these dimensions: the
  repository's `--spacing` token shrinks with viewport width, so `min-h-8` is
  less than 32px in some desktop layouts. Their padding and line height must
  also keep rendered desktop height near 32px; a minimum height by itself does
  not guarantee that.
- Horizontal tabs use the same 32px desktop and 44px narrow-screen targets.
  Their labels stay vertically centered, active indicators remain aligned to
  the bottom edge, and the row may grow when user text sizing needs more room.
- Checkbox rows provide the target through their shared wrapper. Radio and
  switch glyphs may stay visually compact when an associated label provides a
  usable target. Do not enlarge the visible mark just to enlarge its hit area.
- Use the shared primitive defaults for routine page controls. Use the Button
  `controlSize="prominent"` option or an existing intentionally prominent
  navigation/presentation surface when a larger control is part of the design.
- Mobile-only surfaces may keep explicit 44px targets. Preserve larger home
  navigation, onboarding actions, specialized presentation controls, and
  floating-window controls where their workflow needs the extra target.
- Avoid unconditional `h-11`, `min-h-11`, `size-11`, 44px, or large vertical
  padding on routine controls. If a local override is necessary, record why it
  needs to differ from the shared default and check the actual rendered size at
  both narrow and desktop viewport widths.

Responsive verification should read `getBoundingClientRect()` in a real
browser. Check desktop heights, mobile touch targets, focus visibility, text
scaling, and controls inside dialogs or constrained panels. Class-name checks
alone do not establish the rendered size.
