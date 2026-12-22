import { describe, expect, it } from 'vitest'

import { computeActiveTerminalKeyboardLift } from './terminal-keyboard-avoidance-lift'
import { parseTerminalKeyboardAvoidanceMetrics } from './terminal-webview-contract'
import type { TerminalKeyboardAvoidanceMetrics } from './terminal-webview-contract'

const FRAME_HEIGHT = 800
const ROWS = 40
const KEYBOARD_LIFT = 300

function metrics(
  overrides: Partial<TerminalKeyboardAvoidanceMetrics> = {}
): TerminalKeyboardAvoidanceMetrics {
  return { cursorY: 0, contentBottomRow: 0, rows: ROWS, altScreen: false, ...overrides }
}

/** The lift of the standard frame and keyboard for a set of metrics. */
function liftFor(
  overrides: Partial<TerminalKeyboardAvoidanceMetrics> | undefined,
  { keyboardLift = KEYBOARD_LIFT, terminalFrameHeight = FRAME_HEIGHT } = {}
) {
  return computeActiveTerminalKeyboardLift({
    keyboardLift,
    metrics: overrides && metrics(overrides),
    terminalFrameHeight
  })
}

describe('computeActiveTerminalKeyboardLift', () => {
  it('returns 0 when the keyboard is closed', () => {
    expect(liftFor({ cursorY: 30, contentBottomRow: 34 }, { keyboardLift: 0 })).toBe(0)
  })

  it('falls back to the full lift when metrics are missing', () => {
    expect(liftFor(undefined)).toBe(KEYBOARD_LIFT)
  })

  it('falls back to the full lift when rows or frame height are unmeasured', () => {
    expect(liftFor({ rows: 0 })).toBe(KEYBOARD_LIFT)
    expect(liftFor({}, { terminalFrameHeight: 0 })).toBe(KEYBOARD_LIFT)
  })

  it('lifts fully for alt-screen TUIs', () => {
    expect(liftFor({ cursorY: 10, contentBottomRow: 10, altScreen: true })).toBe(KEYBOARD_LIFT)
  })

  it('clears a main-buffer footer while an old payload retains cursor-only behavior', () => {
    const candidate = liftFor({ cursorY: 30, contentBottomRow: 34 })
    const oldPayload = parseTerminalKeyboardAvoidanceMetrics({ cursorY: 30, rows: ROWS })
    const cursorOnly = computeActiveTerminalKeyboardLift({
      keyboardLift: KEYBOARD_LIFT,
      metrics: oldPayload,
      terminalFrameHeight: FRAME_HEIGHT
    })
    expect({ candidate, cursorOnly }).toEqual({ candidate: 220, cursorOnly: 140 })
  })

  it('keeps short output near the top put (no lift)', () => {
    expect(liftFor({ cursorY: 2, contentBottomRow: 5 })).toBe(0)
  })

  it('matches cursor-clearing behavior for a scrolled shell (prompt at the bottom)', () => {
    expect(liftFor({ cursorY: 38, contentBottomRow: 38 })).toBe(KEYBOARD_LIFT)
  })

  it('never exceeds the keyboard lift', () => {
    expect(liftFor({ cursorY: 39, contentBottomRow: 39 })).toBeLessThanOrEqual(KEYBOARD_LIFT)
    // With the drawn row pitch too, and a grid drawn taller than the frame it is lifted in.
    expect(liftFor({ rows: 60, rowPitch: 18, cursorY: 59, contentBottomRow: 59 })).toBe(
      KEYBOARD_LIFT
    )
  })

  it('uses the platform-adjusted lift proportionally on iOS and Android', () => {
    const tui = { cursorY: 30, contentBottomRow: 34 }
    expect({
      android: liftFor(tui, { keyboardLift: 300 }),
      ios: liftFor(tui, { keyboardLift: 266 })
    }).toEqual({ android: 220, ios: 186 })
  })

  /** Base's arithmetic, kept here as the oracle a covered frame must match to the pixel. */
  function baseLift(keyboardLift: number, m: TerminalKeyboardAvoidanceMetrics, frame: number) {
    if (keyboardLift <= 0) {
      return 0
    }
    if (m.rows <= 0 || frame <= 0 || m.altScreen) {
      return keyboardLift
    }
    const rowHeight = frame / m.rows
    const anchorBottom = (Math.max(m.cursorY, m.contentBottomRow) + 1) * rowHeight
    return Math.min(keyboardLift, Math.max(0, anchorBottom + rowHeight - (frame - keyboardLift)))
  }

  describe('a keyboard that covers the frame', () => {
    const lift = (keyboardLift: number, m: TerminalKeyboardAvoidanceMetrics, frame = 713.7) =>
      computeActiveTerminalKeyboardLift({
        keyboardLift,
        metrics: m,
        terminalFrameHeight: frame
      })

    it('keeps base in phone mode, where the fit fills the frame to within a row', () => {
      // Pixel_API_37: 47 rows of 15 px in a 713.7 px frame under a 312 px keyboard.
      const phone = metrics({ rows: 47, rowPitch: 15, cursorY: 46, contentBottomRow: 46 })
      expect(lift(312, phone)).toBe(312)
      expect(lift(312, phone)).toBe(baseLift(312, phone, 713.7))
    })

    it('lifts a desktop-mode grid only by what the keyboard hides of it', () => {
      // Pixel_API_37, measured blank: 40 desktop rows drawn 270 px tall, lifted 312 under the header.
      const drawn270 = metrics({ rows: 40, rowPitch: 6.75, cursorY: 39, contentBottomRow: 39 })
      expect(lift(312, drawn270)).toBe(0)
      expect(lift(312, { ...drawn270, altScreen: true })).toBe(0)
      // 425 px drawn, the dock at 401.7: the caret row's bottom lands on the dock.
      const drawn425 = metrics({ rows: 50, rowPitch: 8.5, cursorY: 49, contentBottomRow: 49 })
      expect(lift(312, drawn425)).toBeCloseTo(23.3, 5)
      expect(lift(312, { ...drawn425, altScreen: true })).toBeCloseTo(23.3, 5)
      // A caret mid-grid lifts only enough to clear its row plus one: 47 x 8.5 + 8.5 - 401.7.
      expect(lift(312, { ...drawn425, cursorY: 46, contentBottomRow: 46 })).toBeCloseTo(6.3, 5)
      expect(lift(312, { ...drawn425, cursorY: 45, contentBottomRow: 45 })).toBe(0)
    })

    it('lifts nothing for a keyboard that is open and covers nothing', () => {
      expect(lift(0, metrics({ rows: 50, rowPitch: 17, cursorY: 49, contentBottomRow: 49 }))).toBe(
        0
      )
    })

    it('stays under the strip while stale rows outlast a rotation or a text-size change', () => {
      const rotated = metrics({ rows: 47, rowPitch: 15, cursorY: 46, contentBottomRow: 46 })
      expect(lift(150, rotated, 300)).toBe(150)
      const resized = metrics({ rows: 47, rowPitch: 18, cursorY: 46, contentBottomRow: 46 })
      expect(lift(312, resized)).toBe(312)
    })

    it('matches base wherever the drawn grid fills the frame, and never lifts past it elsewhere', () => {
      let matched = 0
      let drawnShort = 0
      for (const rows of [8, 26, 47, 50, 80]) {
        for (const rowPitch of [undefined, 5.1, 8.5, 15, 18, 25]) {
          for (const frame of [300, 401.7, 710.33, 713.7]) {
            for (const keyboard of [0.5, 150, 312, 336]) {
              for (const anchor of [0, Math.floor(rows / 2), rows - 1]) {
                const m = metrics({ rows, rowPitch, cursorY: anchor, contentBottomRow: anchor })
                const got = lift(keyboard, m, frame)
                const drawn = rowPitch === undefined ? frame : rows * rowPitch
                // The fit floors rows, so a grid that fills the frame leaves less than a row.
                if (drawn >= frame - (rowPitch ?? 0)) {
                  expect(got).toBe(baseLift(keyboard, m, frame))
                  matched++
                  continue
                }
                expect(got).toBeLessThanOrEqual(keyboard)
                expect(got).toBeLessThanOrEqual(Math.max(0, drawn - (frame - keyboard)) + 1e-9)
                drawnShort++
              }
            }
          }
        }
      }
      // Presence: both halves of the sweep ran.
      expect(matched).toBeGreaterThan(500)
      expect(drawnShort).toBeGreaterThan(500)
    })
  })
})
