import { describe, expect, it, vi } from 'vitest'
import {
  getTerminalLiveAccessoryBytesDecision,
  getTerminalLiveAccessoryLocalEditText,
  getTerminalLiveSpecialKeyDecision
} from './terminal-live-text-commit'

describe('terminal live special key decision', () => {
  it('Given an unmapped key Then ignores it', () => {
    expect(getTerminalLiveSpecialKeyDecision({ key: 'ㅎ', heldText: '', sentText: '' })).toEqual({
      kind: 'ignore'
    })
  })

  // The native edit fires onChangeText and the mirror diff handles the PTY erase.
  it.each([
    ['a held syllable', '한', ''],
    ['only mirrored text', '', 'abc']
  ])('Given Backspace with %s Then edits locally', (_name, heldText, sentText) => {
    expect(getTerminalLiveSpecialKeyDecision({ key: 'Backspace', heldText, sentText })).toEqual({
      kind: 'local-edit'
    })
  })

  it.each([
    ['Backspace with an empty field', 'Backspace', '', '', 'send-now'],
    ['a control key with a held syllable', 'Tab', '글', '한', 'commit-held-then-send'],
    ['a control key with no held syllable', 'ArrowUp', '', 'ls', 'send-now']
  ])('decides %s', (_name, key, heldText, sentText, kind) => {
    expect(getTerminalLiveSpecialKeyDecision({ key, heldText, sentText }).kind).toBe(kind)
  })
})

describe('terminal live accessory bytes decision', () => {
  it.each([
    ['a held syllable', '한', ''],
    ['only mirrored text', '', 'abc']
  ])('Given a local-edit accessory key with %s Then edits locally', (_name, heldText, sentText) => {
    expect(
      getTerminalLiveAccessoryBytesDecision({
        bytes: '\x7f',
        localEdit: 'backspace',
        heldText,
        sentText
      })
    ).toEqual({ kind: 'local-edit', localEdit: 'backspace' })
  })

  it.each([
    {
      name: 'raw accessory bytes with a held syllable commit the held text first',
      input: { bytes: '\x1b', heldText: '한', sentText: '' },
      kind: 'commit-held-then-send'
    },
    {
      name: 'raw accessory bytes with nothing held send immediately',
      input: { bytes: '\x1b', heldText: '', sentText: 'abc' },
      kind: 'send-now'
    },
    {
      name: 'a local-edit accessory key with an empty field sends the raw bytes',
      input: { bytes: '\x7f', localEdit: 'backspace' as const, heldText: '', sentText: '' },
      kind: 'send-now'
    }
  ])('$name', ({ input, kind }) => {
    expect(getTerminalLiveAccessoryBytesDecision(input)).toEqual({ kind, bytes: input.bytes })
  })
})

describe('terminal live accessory local edit text', () => {
  it.each([
    ['', ''],
    ['a', ''],
    ['a🙂', 'a'],
    ['🙂a', '🙂'],
    ['🙂🙂', '🙂'],
    ['a\ud800', 'a'],
    ['a\udc00', 'a'],
    ['\ud800\ud800', '\ud800'],
    ['\udc00\ud800', '\udc00'],
    ['e\u0301', 'e'],
    ['👩‍💻', '👩‍'],
    ['\r\n', '\r']
  ])('preserves code-point deletion for %j', (fieldText, expected) => {
    expect(getTerminalLiveAccessoryLocalEditText({ localEdit: 'backspace', fieldText })).toBe(
      expected
    )
    expect(getTerminalLiveAccessoryLocalEditText({ localEdit: 'delete', fieldText })).toBe(
      fieldText
    )
  })

  it('does not iterate the input prefix to delete the final code point', () => {
    const fieldText = `${'a'.repeat(100_000)}🙂`
    const originalIterator = String.prototype[Symbol.iterator]
    let visits = 0
    const iterator = vi.spyOn(String.prototype, Symbol.iterator).mockImplementation(function* (
      this: string
    ) {
      for (const codePoint of originalIterator.call(this)) {
        visits += 1
        yield codePoint
      }
    })
    let result: string
    try {
      result = getTerminalLiveAccessoryLocalEditText({ localEdit: 'backspace', fieldText })
    } finally {
      iterator.mockRestore()
    }
    expect(result).toBe('a'.repeat(100_000))
    expect(visits).toBeLessThanOrEqual(2)
  })

  it.each([
    ['backspace', '한글', '한'],
    ['backspace', '한', ''],
    ['delete', '한글', '한글']
  ] as const)('Given %s on %s Then the field becomes %j', (localEdit, fieldText, expected) => {
    expect(getTerminalLiveAccessoryLocalEditText({ localEdit, fieldText })).toBe(expected)
  })
})
