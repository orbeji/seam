// SPDX-License-Identifier: MIT

/**
 * The part of a mouse event that tells which button produced it. Both React's
 * synthetic events and the native ones a window listener receives fit it, so
 * the same check opens a menu and keeps a stray press from closing it.
 */
export interface MousePress {
  readonly type: string
  readonly button: number
  /** Which buttons are held, as a bitmask. The right button is bit 2. */
  readonly buttons?: number
  /** React's synthetic events carry the original event here. */
  readonly nativeEvent?: { readonly button?: number; readonly buttons?: number }
}

/** Bit 2 of a `buttons` bitmask marks the right button while it is held. */
const RIGHT_BUTTON = 2

function isRightButton(button: number | undefined, buttons: number | undefined): boolean {
  if (button === RIGHT_BUTTON) return true
  // WSLg and some Wayland sessions report the right button as 0 in `button`
  // but keep the `buttons` bitmask right, so the bitmask is the signal to
  // trust there. A left press sets bit 1 instead and stays out of the menu.
  return typeof buttons === 'number' && (buttons & RIGHT_BUTTON) !== 0
}

/**
 * Whether a mouse event should open a row's secondary menu.
 *
 * A right click normally arrives as a `contextmenu` event, but WSLg and some
 * Wayland sessions deliver the right-button press and drop the `contextmenu`
 * that should follow it. Rows therefore open their menu from the press as well
 * as from the event. Those sessions can also report the press with an
 * unreliable `button`, so the `buttons` bitmask is checked too, on the
 * synthetic event and on the native one behind it.
 */
export function isSecondaryPress(event: MousePress): boolean {
  if (event.type === 'contextmenu') return true
  if (isRightButton(event.button, event.buttons)) return true
  const native = event.nativeEvent
  return native !== undefined && isRightButton(native.button, native.buttons)
}
