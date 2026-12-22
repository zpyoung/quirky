import { describe, expect, it } from 'vitest'

import { buildTerminalShortcutKey, TERMINAL_ACCESSORY_KEYS } from './terminal-accessory-keys'

describe('TERMINAL_ACCESSORY_KEYS', () => {
  it.each([
    ['shiftTab', 'Shift+Tab', '\x1b[Z', 'Shift Tab'],
    ['enter', 'Enter', '\r', 'Enter'],
    ['space', 'Space', ' ', 'Space']
  ])('includes a non-repeatable %s key', (id, label, bytes, accessibilityLabel) => {
    expect(TERMINAL_ACCESSORY_KEYS.find((candidate) => candidate.id === id)).toEqual({
      id,
      label,
      bytes,
      accessibilityLabel
    })
  })

  it('keeps Space near the primary editing keys', () => {
    const ids = TERMINAL_ACCESSORY_KEYS.map((key) => key.id)

    expect(ids.indexOf('space')).toBeGreaterThan(ids.indexOf('shiftTab'))
    for (const later of ['backspace', 'delete', 'arrowUp']) {
      expect(ids.indexOf('space')).toBeLessThan(ids.indexOf(later))
    }
  })

  it('has unique non-empty built-in ids', () => {
    const ids = TERMINAL_ACCESSORY_KEYS.map((key) => key.id)

    expect(ids.every((id) => id.length > 0)).toBe(true)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('keeps all built-in terminal keys byte-backed', () => {
    expect(TERMINAL_ACCESSORY_KEYS.every((key) => key.bytes.length > 0)).toBe(true)
  })

  it('keeps repeat behavior explicit for built-in terminal keys', () => {
    const repeatableIds = new Set([
      'backspace',
      'delete',
      'arrowUp',
      'arrowDown',
      'arrowLeft',
      'arrowRight'
    ])

    for (const key of TERMINAL_ACCESSORY_KEYS) {
      expect(key.repeatable === true).toBe(repeatableIds.has(key.id))
    }
  })

  // prettier-ignore
  it.each([
    ['c', ['ctrl'], 'Ctrl+C', '\x03', 'Ctrl C'],
    ['k', ['ctrl', 'alt'], 'Ctrl+Alt+K', '\x1b\x0b', 'Ctrl Alt K'],
    ['1', ['alt', 'shift'], 'Alt+Shift+1', '\x1b!', 'Alt Shift 1'],
    ['space', [], 'Space', ' ', 'Space'],
    ['space', ['ctrl'], 'Ctrl+Space', '\x00', 'Ctrl Space'],
    ['space', ['alt'], 'Alt+Space', '\x1b ', 'Alt Space'],
    ['tab', ['shift'], 'Shift+Tab', '\x1b[Z', 'Shift Tab'],
    ['enter', [], 'Enter', '\r', 'Enter'],
    ['arrowRight', ['ctrl', 'shift'], 'Ctrl+Shift+→', '\x1b[1;6C', 'Ctrl Shift →'],
    ['delete', ['alt'], 'Alt+Del', '\x1b[3;3~', 'Alt Del'],
    ['f1', [], 'F1', '\x1bOP', 'F1'],
    ['f5', ['shift'], 'Shift+F5', '\x1b[15;2~', 'Shift F5']
  ] as const)('builds %s with %j as %s', (key, modifiers, label, bytes, accessibilityLabel) => {
    expect(buildTerminalShortcutKey({ key, modifiers: [...modifiers] })).toEqual({
      label,
      bytes,
      accessibilityLabel
    })
  })

  it('builds desktop bytes for Shift+Enter and Ctrl+Backspace', () => {
    expect(buildTerminalShortcutKey({ key: 'enter', modifiers: ['shift'] })?.bytes).toBe(
      '\x1b[13;2u'
    )
    expect(buildTerminalShortcutKey({ key: 'backspace', modifiers: ['ctrl'] })?.bytes).toBe('\x17')
  })

  it('rejects control combinations that terminals cannot encode as control bytes', () => {
    expect(buildTerminalShortcutKey({ key: '1', modifiers: ['ctrl'] })).toBeNull()
  })
})
