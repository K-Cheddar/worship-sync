---
name: floating-window-ui
description: WorshipSync rules for FloatingWindow descendants and owner-aware Radix overlays. Use when changing FloatingWindow, shared portal primitives, dialogs, menus, popovers, selects, sheets, context menus, or UI rendered inside a floating window.
---

# Floating Window UI

Use this skill whenever a change touches `FloatingWindow` or an overlay/portal-based control that can render inside one. This is a live controller/editor boundary: an overlay that is visually misplaced or cannot receive input can interrupt an operator during a service.

## Canonical architecture

The canonical implementation is:

- `client/src/components/FloatingWindow/FloatingWindow.tsx`
- `client/src/components/FloatingWindow/FloatingWindowPortalContext.tsx`
- `client/src/components/FloatingWindow/FloatingWindowZIndexContext.tsx`
- `client/src/components/ui/Popover.tsx`
- `client/src/components/ui/Select.tsx`
- `client/src/components/ui/DropdownMenu.tsx`
- `client/src/components/ui/dialog.tsx`
- `client/src/components/ui/sheet.tsx`
- `client/src/components/ui/context-menu.tsx`

`FloatingWindow` creates one owner-document overlay host per window. The host is outside the window's `overflow-hidden` and transform contexts, but shared primitives discover it through React context. Radix portals therefore remain real portals while staying in the window's managed stacking layer. Open poppers use Radix's continuous position update mode in this boundary so drag and resize do not leave an overlay behind.

Normal application UI has no provider and keeps Radix's normal portal behavior. Nested overlays inherit the nearest host through React ownership, including dialog/sheet content and nested menus/submenus.

## Ownership and browser globals

For DOM/window behavior associated with a floating-window or portal element, resolve ownership from the element or configured host:

- use `element.ownerDocument`;
- use `ownerDocument.defaultView` when a window object is needed;
- use the configured portal container when selecting a portal target.

Do not blindly use the module-global `document` or `window` for cross-window portal behavior. Global fallbacks are acceptable for ordinary application-level defaults such as the controller-root modal fallback when no owner host exists.

## Overlay behavior

- Popover, Select, DropdownMenu, ContextMenu, Dialog, and Sheet primitives use the nearest host automatically.
- Radix owns focus scopes, outside interaction, Escape handling, and focus restoration. Preserve those behaviors when adding handlers; test them through accessible interactions.
- Keep proper portal semantics. Do not convert a shared primitive to inline rendering just to make a floating-window caller work.
- A primitive's `portal={false}` is an exceptional, intentional inline-rendering override. It is not the standard FloatingWindow integration.
- Explicit portal containers such as `Modal`'s controller-root behavior and `Drawer`'s caller-provided parent remain valid semantic overrides. They must take precedence over the automatic host.

## Stacking and multiple windows

Use `FloatingWindowZIndexContext` as the stacking authority. A window's overlay host follows that window's managed z-index; do not introduce arbitrary ever-higher constants or feature-specific z-index escalation. Raising/focusing a window must also make its overlay host usable above unrelated windows.

When two windows are open, each must have an independent host. An overlay from window A must never be sent to window B's host or a global body layer that can sit below B. Verify both ownership and interaction when changing this path.

## What not to do

- Do not add `disablePortal` to a feature because it happens to render in `FloatingWindow`.
- Do not portal directly to global `document.body` from a floating-window feature.
- Do not add random z-index escalation to hide an ownership problem.
- Do not create feature-specific floating-window overlay providers or positioning hacks.
- Do not remove an explicit portal override without reviewing its separate semantic reason.
- Do not change drag, resize, minimize/restore, close animation, or normal non-floating overlay styling as incidental cleanup.

## Required review and test checklist

For a change in this area, inspect the shared primitive and at least one real caller. Cover, as applicable:

1. normal open and placement;
2. option/item selection;
3. nested menu/submenu;
4. outside interaction and Escape dismissal;
5. focus on open and restoration on close;
6. two simultaneous windows with independent hosts and stacking;
7. minimize/restore, drag, and resize while an overlay is open;
8. unmount/close cleanup with no leaked host or event listener;
9. ordinary non-floating behavior;
10. intentional explicit container and inline exceptions.

Use Testing Library accessible queries and `user-event`. Do not test only context values or DOM traversal; assert useful interaction behavior and scope host queries with `within` when host ownership itself is the contract.
