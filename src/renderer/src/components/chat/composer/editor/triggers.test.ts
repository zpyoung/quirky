import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { detectTrigger } from './triggers'

function triggerAtEnd(doc: string) {
  return detectTrigger(EditorState.create({ doc, selection: { anchor: doc.length } }))
}

describe('detectTrigger', () => {
  it('finds a slash command at the start and an @ file after a space', () => {
    expect(triggerAtEnd('/mod')).toEqual({ kind: '/', query: 'mod', from: 0, to: 4 })
    expect(triggerAtEnd('open @src')).toEqual({ kind: '@', query: 'src', from: 5, to: 9 })
  })

  it('keeps /switch open across the space so its argument can be completed', () => {
    expect(triggerAtEnd('/switch co')).toEqual({ kind: '/', query: 'switch co', from: 0, to: 10 })
    expect(triggerAtEnd('/switch ')).toEqual({ kind: '/', query: 'switch ', from: 0, to: 8 })
    expect(triggerAtEnd('then /switch pi')).toEqual({
      kind: '/',
      query: 'switch pi',
      from: 5,
      to: 15
    })
  })

  it('ends other commands at the space and ignores /switch typed mid-word', () => {
    expect(triggerAtEnd('/model opus')).toBeNull()
    expect(triggerAtEnd('a/switch co')).toBeNull()
  })

  it('opens the peer picker on @@ ahead of the file picker, and keeps a single @ for files', () => {
    expect(triggerAtEnd('ask @@ne')).toEqual({ kind: '@@', query: 'ne', from: 4, to: 8 })
    expect(triggerAtEnd('ask @@codex/gp')).toEqual({
      kind: '@@',
      query: 'codex/gp',
      from: 4,
      to: 14
    })
    expect(triggerAtEnd('ask @ne')).toEqual({ kind: '@', query: 'ne', from: 4, to: 7 })
  })

  it('ignores a diff hunk header and @@ inside a fence', () => {
    expect(triggerAtEnd('@@ -12,4 +12,6 @@')).toBeNull()
    expect(triggerAtEnd('```\n@@ne')).toBeNull()
  })
})
