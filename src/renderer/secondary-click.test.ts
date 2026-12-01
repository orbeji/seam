// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest'
import type { MouseEvent as ReactMouseEvent } from 'react'
import { isSecondaryPress } from './secondary-click'

function press(type: string, button: number, buttons?: number): ReactMouseEvent {
  return {
    type,
    button,
    ...(buttons === undefined ? {} : { buttons })
  } as unknown as ReactMouseEvent
}

describe('isSecondaryPress', () => {
  it('opens the menu on a right-button press even without a contextmenu event', () => {
    expect(isSecondaryPress(press('mousedown', 2))).toBe(true)
  })

  it('opens the menu on a contextmenu event, including the keyboard one', () => {
    expect(isSecondaryPress(press('contextmenu', 0))).toBe(true)
  })

  it('ignores a left-button press', () => {
    expect(isSecondaryPress(press('mousedown', 0))).toBe(false)
    expect(isSecondaryPress(press('mousedown', 0, 1))).toBe(false)
  })

  it('ignores a middle-button press', () => {
    expect(isSecondaryPress(press('mousedown', 1, 4))).toBe(false)
  })

  // WSLg can report the right press as button 0 while the buttons bitmask still
  // marks the right button as held, and it may drop the contextmenu event.
  it('trusts the buttons bitmask when the button number is unreliable', () => {
    expect(isSecondaryPress(press('mousedown', 0, 2))).toBe(true)
  })

  it('checks the native event behind a synthetic one', () => {
    const event = {
      type: 'mousedown',
      button: 0,
      buttons: 0,
      nativeEvent: { button: 0, buttons: 2 }
    } as unknown as ReactMouseEvent
    expect(isSecondaryPress(event)).toBe(true)
  })

  // The same check guards the window's close listener, which receives a native
  // event rather than React's synthetic one.
  it('accepts a native mouse event', () => {
    expect(isSecondaryPress({ type: 'mousedown', button: 0, buttons: 2 })).toBe(true)
    expect(isSecondaryPress({ type: 'mousedown', button: 0, buttons: 1 })).toBe(false)
  })
})
