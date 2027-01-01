import { useState, type ComponentProps } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import Modal from "./Modal";
import ConfirmDialog from "./ConfirmDialog";
import FloatingWindow from "../FloatingWindow/FloatingWindow";
import { FloatingWindowZIndexProvider } from "../FloatingWindow/FloatingWindowZIndexContext";
import Select from "../Select/Select";
import Drawer from "../Drawer/Drawer";
import { dispatchNativeBackAsEscape } from "../../utils/nativeBackButton";
import { Sheet, SheetContent, SheetTitle } from "../ui/sheet";

const DialogExample = ({ busy = false, onCloseAutoFocus }: { busy?: boolean; onCloseAutoFocus?: ComponentProps<typeof Modal>["onCloseAutoFocus"] }) => {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" onClick={() => setOpen(true)}>Open review</button>
    <button type="button">Outside target</button>
    <Modal isOpen={open} onClose={() => setOpen(false)} title="Review" description="Review this action." busy={busy} onCloseAutoFocus={onCloseAutoFocus}>
      <button type="button">First action</button>
      <button type="button">Last action</button>
    </Modal>
  </>;
};

const NestedDialogExample = () => {
  const [parentOpen, setParentOpen] = useState(false);
  const [childOpen, setChildOpen] = useState(false);
  return <>
    <button type="button" onClick={() => setParentOpen(true)}>Open parent review</button>
    <Modal isOpen={parentOpen} onClose={() => setParentOpen(false)} title="Parent review">
      <button type="button" onClick={() => setChildOpen(true)}>Open nested review</button>
      <Modal isOpen={childOpen} onClose={() => setChildOpen(false)} title="Nested review">
        <p>Nested content</p>
      </Modal>
    </Modal>
  </>;
};

test("traps keyboard focus, dismisses with Escape and restores the opener", async () => {
  const user = userEvent.setup();
  render(<DialogExample />);
  const trigger = screen.getByRole("button", { name: "Open review" });
  const triggerFocus = jest.spyOn(trigger, "focus");
  await user.click(trigger);
  expect(screen.getByRole("dialog", { name: "Review" })).toHaveAccessibleDescription("Review this action.");
  expect(screen.getByRole("button", { name: "Close modal" })).toHaveFocus();
  await user.tab({ shift: true });
  expect(screen.getByRole("button", { name: "Last action" })).toHaveFocus();
  await user.tab();
  expect(screen.getByRole("button", { name: "Close modal" })).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  await waitFor(() => expect(trigger).toHaveFocus());
  expect(triggerFocus).toHaveBeenLastCalledWith({ preventScroll: true });
});

test("routes native back through the topmost dialog and marks it consumed", async () => {
  const user = userEvent.setup();
  render(<NestedDialogExample />);
  await user.click(screen.getByRole("button", { name: "Open parent review" }));
  await user.click(screen.getByRole("button", { name: "Open nested review" }));

  const childBack = dispatchNativeBackAsEscape();
  expect(childBack.defaultPrevented).toBe(true);
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Nested review" })).not.toBeInTheDocument());
  expect(screen.getByRole("dialog", { name: "Parent review" })).toBeInTheDocument();

  const parentBack = dispatchNativeBackAsEscape();
  expect(parentBack.defaultPrevented).toBe(true);
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Parent review" })).not.toBeInTheDocument());
});

test("restores the opener when a close-focus callback observes the event", async () => {
  const user = userEvent.setup();
  const onCloseAutoFocus = jest.fn();
  render(<DialogExample onCloseAutoFocus={onCloseAutoFocus} />);
  const trigger = screen.getByRole("button", { name: "Open review" });
  await user.click(trigger);
  await user.keyboard("{Escape}");
  await waitFor(() => expect(onCloseAutoFocus).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(trigger).toHaveFocus());
});

test("respects a close-focus callback that prevents default", async () => {
  const user = userEvent.setup();
  const onCloseAutoFocus = jest.fn((event: Parameters<NonNullable<ComponentProps<typeof Modal>["onCloseAutoFocus"]>>[0]) => {
    event.preventDefault();
    screen.getByRole("button", { name: "Outside target" }).focus();
  });
  render(<DialogExample onCloseAutoFocus={onCloseAutoFocus} />);
  const trigger = screen.getByRole("button", { name: "Open review" });
  await user.click(trigger);
  await user.keyboard("{Escape}");
  await waitFor(() => expect(onCloseAutoFocus).toHaveBeenCalledTimes(1));
  expect(screen.getByRole("button", { name: "Outside target" })).toHaveFocus();
  expect(trigger).not.toHaveFocus();
});

test("busy blocks close, Escape and outside dismissal", async () => {
  const user = userEvent.setup();
  const { rerender } = render(<DialogExample busy />);
  const outside = screen.getByRole("button", { name: "Outside target" });
  await user.click(screen.getByRole("button", { name: "Open review" }));
  expect(screen.getByRole("button", { name: "Close modal" })).toBeDisabled();
  await user.keyboard("{Escape}");
  fireEvent.pointerDown(outside);
  expect(screen.getByRole("dialog")).toHaveAttribute("aria-busy", "true");
  rerender(<DialogExample />);
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

test("headerless full-screen dialogs use their supplied accessible name", () => {
  render(<Modal isOpen onClose={jest.fn()} ariaLabel="Photo from Alex" description="Shared photo" size="full" showCloseButton={false}>Photo</Modal>);
  expect(screen.getByRole("dialog", { name: "Photo from Alex" })).toHaveAccessibleDescription("Shared photo");
  expect(screen.getByTestId("modal-surface")).toHaveClass("safe-area-fullscreen-surface");
});

test("keeps the requested modal width inside the safe-area viewport", () => {
  render(<Modal isOpen onClose={jest.fn()} title="Compact review" size="md">Review details</Modal>);
  const dialog = screen.getByRole("dialog", { name: "Compact review" });
  expect(dialog).toHaveClass("safe-area-modal-viewport", "max-w-2xl");
  expect(dialog.style.getPropertyValue("--modal-max-width")).toBe("42rem");
});

test("confirmation disables duplicate actions while busy", () => {
  const onConfirm = jest.fn();
  const onCancel = jest.fn();
  render(<ConfirmDialog open title="Remove guest?" description="Remove this guest from the schedule." confirmLabel="Removing…" destructive busy onConfirm={onConfirm} onCancel={onCancel} />);
  expect(screen.getByRole("button", { name: "Removing…" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Removing…" }));
  expect(onConfirm).not.toHaveBeenCalled();
});

test("dialogs inherit independent floating-window hosts and restore focus", async () => {
  const user = userEvent.setup();
  const { unmount } = render(<FloatingWindowZIndexProvider>
    <FloatingWindow title="First window" onClose={jest.fn()}><DialogExample /></FloatingWindow>
    <FloatingWindow title="Second window" onClose={jest.fn()}><DialogExample /></FloatingWindow>
  </FloatingWindowZIndexProvider>);
  const triggers = screen.getAllByRole("button", { name: "Open review" });
  const hosts = screen.getAllByTestId("floating-window-overlay-host");
  await user.click(triggers[0]);
  expect(within(hosts[0]).getByRole("dialog", { name: "Review" })).toBeInTheDocument();
  expect(within(hosts[0]).getByRole("dialog", { name: "Review" })).toHaveClass("safe-area-modal-viewport");
  expect(within(hosts[1]).queryByRole("dialog")).not.toBeInTheDocument();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(triggers[0]).toHaveFocus());
  await user.click(triggers[1]);
  expect(within(hosts[1]).getByRole("dialog", { name: "Review" })).toBeInTheDocument();
  expect(within(hosts[0]).queryByRole("dialog")).not.toBeInTheDocument();
  unmount();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.queryByTestId("floating-window-overlay-host")).not.toBeInTheDocument();
});

test("floating-window portals retain safe-area insets from their full-viewport host", () => {
  const root = document.documentElement;
  root.style.setProperty("--app-safe-area-top", "24px");
  root.style.setProperty("--app-safe-area-right", "48px");
  root.style.setProperty("--app-safe-area-bottom", "32px");
  root.style.setProperty("--app-safe-area-left", "20px");
  const { unmount } = render(<FloatingWindowZIndexProvider>
    <FloatingWindow title="Tools" onClose={jest.fn()}>
      <Modal isOpen onClose={jest.fn()} title="Window review" size="full">
        Window modal content
      </Modal>
      <Sheet open>
        <SheetContent side="right">
          <SheetTitle>Window options</SheetTitle>
        </SheetContent>
      </Sheet>
      <Drawer isOpen onClose={jest.fn()} title="Window drawer" position="left">
        Window drawer content
      </Drawer>
    </FloatingWindow>
  </FloatingWindowZIndexProvider>);

  const host = screen.getByTestId("floating-window-overlay-host");
  expect(host).toHaveStyle({ position: "fixed", inset: "0" });
  expect(screen.getByTestId("modal-surface")).toHaveClass("safe-area-fullscreen-surface");
  const ownedSheets = within(host).getAllByTestId("sheet-content");
  expect(ownedSheets).toHaveLength(2);
  ownedSheets.forEach((sheet) => expect(sheet).toHaveClass("safe-area-sheet-content"));
  unmount();
  root.style.removeProperty("--app-safe-area-top");
  root.style.removeProperty("--app-safe-area-right");
  root.style.removeProperty("--app-safe-area-bottom");
  root.style.removeProperty("--app-safe-area-left");
});

test("unowned sheets retain content inset padding over an edge-to-edge surface", () => {
  render(
    <Sheet open>
      <SheetContent side="left">
        <SheetTitle>Page options</SheetTitle>
      </SheetContent>
    </Sheet>,
  );

  const sheet = screen.getByRole("dialog", { name: "Page options" });
  expect(sheet).toHaveClass("safe-area-sheet-content", "bg-sheet-surface");
});

test("only the upper confirmation dismisses on Escape", async () => {
  const user = userEvent.setup();
  const Nested = () => {
    const [open, setOpen] = useState(false);
    return <Modal isOpen onClose={jest.fn()} title="Editor">
      <button type="button" onClick={() => setOpen(true)}>Delete</button>
      <ConfirmDialog open={open} title="Delete item?" description="Review deletion." confirmLabel="Delete item" zIndexLevel={2} onConfirm={jest.fn()} onCancel={() => setOpen(false)} />
    </Modal>;
  };
  render(<Nested />);
  await user.click(screen.getByRole("button", { name: "Delete" }));
  expect(screen.getByRole("dialog", { name: "Delete item?" })).toHaveClass("z-[55]");
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog", { name: "Delete item?" })).not.toBeInTheDocument();
  expect(screen.getByRole("dialog", { name: "Editor" })).toBeInTheDocument();
});

test("confirming a nested deletion closes only its confirmation and restores focus in the parent", async () => {
  const user = userEvent.setup();
  const Nested = () => {
    const [open, setOpen] = useState(false);
    return <>
      <Modal isOpen title="Media Library" onClose={jest.fn()} size="full">
        <button type="button" onClick={() => setOpen(true)}>Delete media</button>
      </Modal>
      <ConfirmDialog
        open={open}
        title="Delete media?"
        description="This removes the selected media."
        confirmLabel="Delete"
        onConfirm={() => setOpen(false)}
        onCancel={() => setOpen(false)}
      />
    </>;
  };
  render(<Nested />);

  const parent = screen.getByRole("dialog", { name: "Media Library" });
  await user.click(screen.getByRole("button", { name: "Delete media" }));
  await user.click(screen.getByRole("button", { name: /^Delete$/ }));

  expect(screen.queryByRole("dialog", { name: "Delete media?" })).not.toBeInTheDocument();
  expect(parent).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Delete media" })).toHaveFocus();
});

test("unowned page dialogs stay in the application layer below unrelated floating windows", async () => {
  const user = userEvent.setup();
  const Example = () => {
    const [open, setOpen] = useState(false);
    const [value, setValue] = useState("first");
    return <FloatingWindowZIndexProvider>
      <FloatingWindow title="Tools" onClose={jest.fn()}>Window tools</FloatingWindow>
      <button onClick={() => setOpen(true)}>Open page dialog</button>
      <Modal isOpen={open} title="Page dialog" onClose={() => setOpen(false)}>
        <Select label="Choice" value={value} onChange={setValue} options={[{ value: "first", label: "First" }, { value: "second", label: "Second" }]} />
      </Modal>
    </FloatingWindowZIndexProvider>;
  };
  render(<Example />);
  const trigger = screen.getByRole("button", { name: "Open page dialog" });
  await user.click(trigger);
  const dialog = screen.getByRole("dialog", { name: "Page dialog" });
  const host = screen.getByTestId("modal-overlay-host");
  const floatingWindow = screen.getByTestId("floating-window");
  expect(within(host).getByRole("dialog", { name: "Page dialog" })).toBe(dialog);
  expect(host).toHaveStyle({ zIndex: 50 });
  expect(Number(host.style.zIndex)).toBeLessThan(Number(floatingWindow.style.zIndex));
  await user.click(screen.getByRole("combobox", { name: "Choice:" }));
  await user.click(within(host).getByRole("option", { name: "Second" }));
  expect(screen.getByRole("combobox")).toHaveTextContent("Second");
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  await waitFor(() => expect(trigger).toHaveFocus());
});

test("supports contained scrolling while preserving the modal viewport cap", () => {
  render(
    <Modal isOpen onClose={jest.fn()} title="Upload files" contentClassName="flex flex-col overflow-hidden">
      <div role="region" aria-label="Selected files" tabIndex={0} className="min-h-0 flex-1 overflow-y-auto">
        Selected files
      </div>
    </Modal>,
  );
  const content = screen.getByTestId("modal-content");
  expect(content).toHaveClass("flex", "flex-col", "overflow-hidden");
  expect(content).not.toHaveClass("overflow-y-auto");
  expect(screen.getByRole("dialog", { name: "Upload files" })).toHaveClass("max-h-[90vh]");
});
