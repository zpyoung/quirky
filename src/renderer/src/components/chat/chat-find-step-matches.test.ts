import { describe, expect, it } from 'vitest'
import {
  chatFindStepHits,
  mergeChatFindEntries,
  steppedChatFindIndex,
  survivingChatFindStepHit,
  type ChatFindStepHit
} from './chat-find-step-matches'
import type { ChatFindStepText } from './chat-find-step-text'

const edit: ChatFindStepText = {
  key: 'edit',
  fields: [
    { field: 'name', text: 'Edit' },
    { field: 'command', text: 'skillfilesheet: SkillFileSheet.tsx' }
  ]
}
const read: ChatFindStepText = {
  key: 'read',
  fields: [{ field: 'output', text: 'export function SkillFileSheet()' }]
}

describe('chatFindStepHits', () => {
  it('finds every match, case-insensitively, in step then field order', () => {
    expect(chatFindStepHits([edit, read], 'SkillFileSheet')).toEqual([
      { stepKey: 'edit', field: 'command', occurrence: 0 },
      { stepKey: 'edit', field: 'command', occurrence: 1 },
      { stepKey: 'read', field: 'output', occurrence: 0 }
    ])
  })

  it('finds nothing for an empty query', () => {
    expect(chatFindStepHits([edit], '')).toEqual([])
  })

  it('answers a new query rather than the one it last kept', () => {
    expect(chatFindStepHits([edit], 'SkillFileSheet')).toHaveLength(2)
    expect(chatFindStepHits([edit], 'edit')).toEqual([
      { stepKey: 'edit', field: 'name', occurrence: 0 }
    ])
  })
})

describe('mergeChatFindEntries', () => {
  // Positions stand in for document order: a run ends at its number.
  const hit = (stepKey: string): ChatFindStepHit => ({ stepKey, field: 'output', occurrence: 0 })

  it("puts a run's step hits after the drawn matches inside it and before the next ones", () => {
    const entries = mergeChatFindEntries(
      [1, 5, 9],
      [
        { run: 6, hits: [hit('a'), hit('b')] },
        { run: 7, hits: [] }
      ],
      (dom, run) => dom < run
    )
    expect(entries).toEqual([
      { kind: 'dom', dom: 1 },
      { kind: 'dom', dom: 5 },
      { kind: 'step', run: 6, hit: hit('a') },
      { kind: 'step', run: 6, hit: hit('b') },
      { kind: 'dom', dom: 9 }
    ])
  })
})

describe('survivingChatFindStepHit', () => {
  const entries = mergeChatFindEntries(
    [0],
    [
      {
        run: 'run',
        hits: chatFindStepHits([edit, read], 'SkillFileSheet')
      }
    ],
    () => true
  )

  it('finds the same hit again after the list was rebuilt', () => {
    expect(
      survivingChatFindStepHit(entries, { stepKey: 'edit', field: 'command', occurrence: 1 })
    ).toBe(2)
  })

  it('falls back to the first hit left in the step, then to none', () => {
    expect(
      survivingChatFindStepHit(entries, { stepKey: 'read', field: 'output', occurrence: 4 })
    ).toBe(3)
    expect(
      survivingChatFindStepHit(entries, { stepKey: 'gone', field: 'output', occurrence: 0 })
    ).toBe(-1)
  })
})

describe('steppedChatFindIndex', () => {
  it('cycles forward and back, wrapping at both ends', () => {
    expect(steppedChatFindIndex(2, 1, 3)).toBe(0)
    expect(steppedChatFindIndex(0, -1, 3)).toBe(2)
    expect(steppedChatFindIndex(-1, 1, 3)).toBe(0)
    expect(steppedChatFindIndex(-1, -1, 3)).toBe(2)
    expect(steppedChatFindIndex(0, 1, 0)).toBe(-1)
  })
})
