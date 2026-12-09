import { describe, expect, it } from 'vitest'
import { normalizeEditorEndOfLine, resolveNewModelLineEnding } from './editor-end-of-line'

describe('resolveNewModelLineEnding', () => {
  it('keeps the editor default on auto', () => {
    expect(resolveNewModelLineEnding({ setting: 'auto', language: 'plaintext' })).toBeNull()
  })

  it('applies an explicit choice', () => {
    expect(resolveNewModelLineEnding({ setting: 'lf', language: 'typescript' })).toBe('\n')
    expect(resolveNewModelLineEnding({ setting: 'crlf', language: 'typescript' })).toBe('\r\n')
  })

  it('keeps the built-in LF default for shell scripts', () => {
    expect(resolveNewModelLineEnding({ setting: 'crlf', language: 'shellscript' })).toBeNull()
  })

  it('treats missing or unknown settings as auto', () => {
    expect(normalizeEditorEndOfLine(undefined)).toBe('auto')
    expect(normalizeEditorEndOfLine('cr')).toBe('auto')
  })
})
