import { describe, expect, it } from 'vitest'
import { messageRow, promptRow, turnRow, approvalBody } from '../mercury/mercury-chat-rows'
import {
  MercuryRowRevisions,
  mercuryPromptRequestKey,
  mercuryTimelineEvents
} from './mercury-supervisor-timeline'

describe('mercuryTimelineEvents', () => {
  it("opens a turn under its admission id and closes it with the owner's verdict", () => {
    const running = turnRow('adm-1', 'running', { startedAt: 5, now: 5 })
    expect(mercuryTimelineEvents({ kind: 'item', item: running }, 9)).toEqual([
      { type: 'turn.open', turn: 'adm-1', at: 5 }
    ])
    // a settled turn row is the assembler's to write; only the ending says it
    const done = turnRow('adm-1', 'completed', { startedAt: 5, now: 9 }, 'success')
    expect(mercuryTimelineEvents({ kind: 'item', item: done }, 9)).toEqual([])
    expect(
      mercuryTimelineEvents(
        { kind: 'turn-ended', admissionId: 'adm-1', state: 'unverifiable', outcome: 'failure' },
        9
      )
    ).toEqual([
      { type: 'turn.end', turn: 'adm-1', at: 9, state: 'interrupted', outcome: 'failure' }
    ])
  })

  it('revises a streaming reply in place and closes it once complete', () => {
    const streaming = messageRow('adm-1', 0, 'Hel', null)
    const complete = messageRow('adm-1', 0, 'Hello', 12)
    const [open] = mercuryTimelineEvents({ kind: 'item', item: streaming }, 10)
    const [close] = mercuryTimelineEvents({ kind: 'item', item: complete }, 12)
    expect(open).toMatchObject({
      type: 'item.update',
      item: streaming.itemId,
      join: { turn: 'adm-1' }
    })
    expect(close).toMatchObject({ type: 'item.close', item: streaming.itemId, body: complete.body })
  })

  it('offers a pending prompt as a request and withdraws it under the same key', () => {
    const prompt = {
      promptId: 'p-1',
      kind: 'approval' as const,
      admissionId: 'adm-1',
      executionGeneration: 1,
      choices: ['once', 'deny']
    }
    const row = promptRow(prompt, approvalBody(prompt, { tool_name: 'terminal' }))
    expect(mercuryTimelineEvents({ kind: 'item', item: row }, 1)).toEqual([
      { type: 'request.open', request: row.itemId, body: row.body, join: { turn: 'adm-1' } }
    ])
    expect(mercuryPromptRequestKey('p-1')).toBe(row.itemId)
    expect(mercuryTimelineEvents({ kind: 'prompt-closed', promptId: 'p-1' }, 2)).toEqual([
      { type: 'request.withdrawn', request: row.itemId }
    ])
  })
})

describe('MercuryRowRevisions', () => {
  it('sends a row replayed on attach and held during a send once, keeping every real revision', () => {
    const revisions = new MercuryRowRevisions()
    const draft = { kind: 'item' as const, item: messageRow('adm-1', 0, 'Hel', null) }
    const done = { kind: 'item' as const, item: messageRow('adm-1', 0, 'Hello', 12) }
    const ended = {
      kind: 'turn-ended' as const,
      admissionId: 'adm-1',
      state: 'completed' as const,
      outcome: 'success' as const
    }

    expect(revisions.fresh([draft])).toEqual([draft])
    // the same row again from the held updates, then its real revision and the ending
    expect(revisions.fresh([draft, done, ended])).toEqual([done, ended])
    expect(revisions.fresh([done])).toEqual([])
    // a body that returns to an earlier revision is still a change
    expect(revisions.fresh([draft])).toEqual([draft])
  })
})
