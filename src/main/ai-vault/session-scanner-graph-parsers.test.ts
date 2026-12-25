import { describe, expect, it, vi } from 'vitest'
import { createAccumulator } from './session-scanner-accumulator'
import { consumeRovoHistoryEntry } from './session-scanner-graph-parsers'

describe('AI Vault graph session parsers', () => {
  it('folds large Rovo prompt parts without joining the selected text', () => {
    const accumulator = createAccumulator({
      agent: 'rovo',
      file: { path: '/rovo/metadata.json', mtimeMs: 0, modifiedAt: '2026-05-01T10:00:00.000Z' },
      sessionId: 'rovo-session'
    })
    const joinSpy = vi.spyOn(Array.prototype, 'join')
    consumeRovoHistoryEntry(accumulator, {
      kind: 'request',
      parts: [
        { part_kind: 'tool-output', content: 'ignored' },
        { part_kind: 'user-prompt', content: 'Rovo prompt '.repeat(80) },
        { part_kind: 'text', text: 'tail' }
      ]
    })
    const joinCalls = joinSpy.mock.calls.length
    joinSpy.mockRestore()

    expect(joinCalls).toBe(0)
    for (const text of [accumulator.title, accumulator.previewMessages[0]?.text]) {
      expect(text).toMatch(/^Rovo prompt Rovo prompt.*\.\.\.$/)
    }
  })
})
