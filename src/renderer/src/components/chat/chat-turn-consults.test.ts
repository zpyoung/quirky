import { beforeEach, describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session-journal-types'
import { chatBlockRowKind } from './chat-block-row-kind'
import { projectChatTurns } from './chat-turns'

import { row, user, reply, options, resetSequence } from './chat-turns.test-fixture'

describe('projectChatTurns with consults', () => {
  beforeEach(resetSequence)

  const peer = {
    name: 'fable',
    agent: 'claude',
    model: 'claude-fable-5-2',
    effort: 'high',
    color: 'peer-3',
    harnessVersion: '3.1.0'
  } as const

  const card = (
    itemId: string,
    fields: {
      consultId?: string
      state: 'running' | 'replied' | 'failed' | 'incomplete'
      askedBy?: 'lead' | 'owner'
      reply?: string | null
      name?: string
      finishedAt?: number | null
    },
    extra: Partial<AgentJournalRenderItem> = {}
  ) =>
    row(
      itemId,
      {
        kind: 'peer-card',
        consultId: fields.consultId ?? 'c-1',
        peerSessionId: `peer-${fields.name ?? 'fable'}`,
        peer: { ...peer, name: fields.name ?? 'fable' },
        askedBy: fields.askedBy ?? 'lead',
        brief: 'Is the flag safe?',
        debate: null,
        state: fields.state,
        activity: null,
        reply: fields.reply ?? null,
        failure:
          fields.state === 'failed'
            ? { reason: 'crashed', detail: 'exit 1', resetsAt: null }
            : null,
        usage: null,
        modelChangedFrom: null,
        startedAt: 1,
        finishedAt: fields.finishedAt ?? null
      },
      extra
    )

  const round = (itemId: string, roundNumber: number, state: 'running' | 'finished') =>
    row(itemId, {
      kind: 'debate-round',
      debateId: 'd-1',
      peerName: 'neon',
      topic: 'per-worktree cache?',
      round: roundNumber,
      rounds: 3,
      state,
      summaryItemId: null,
      decision: { state: 'available', decisionId: null, reason: null }
    })

  const openPoint = (state: 'open' | 'dismissed', extra: Partial<AgentJournalRenderItem> = {}) =>
    row(
      'op-1',
      {
        kind: 'open-point',
        openPointId: 'op-1',
        peerName: 'neon',
        text: 'the renew holds the lock throughout',
        source: 'lead',
        sourceItemId: null,
        state,
        resolvedAt: null,
        deliveredToLead: false
      },
      extra
    )

  it('revises a peer card in place where it first appeared', () => {
    const items = [
      user('u1'),
      card('pc-1', { state: 'running' }),
      reply('a1', 'Waiting on fable.'),
      card('pc-1', { state: 'replied', reply: 'Not safe.' }, { revision: 2 })
    ]
    const [turn] = projectChatTurns(items, options)
    expect(turn?.blocks.map((block) => block.type)).toEqual(['peer-card', 'prose'])
    const block = turn?.blocks[0]
    expect(block?.type === 'peer-card' && block.item.body.state).toBe('replied')
  })

  it('stacks a fan-out’s cards in finish order, running ones after in start order', () => {
    const items = [
      user('u1', '@@sol @@neon @@fable @@ash compare'),
      card('pc-sol', { state: 'running', name: 'sol' }),
      card('pc-neon', { state: 'running', name: 'neon' }),
      reply('a1', 'Waiting on four peers.'),
      card('pc-fable', { state: 'running', name: 'fable' }),
      card('pc-ash', { state: 'running', name: 'ash' }),
      card('pc-fable', { state: 'replied', name: 'fable', finishedAt: 50 }, { revision: 2 }),
      card('pc-sol', { state: 'failed', name: 'sol', finishedAt: 70 }, { revision: 2 }),
      card('pc-other', { consultId: 'c-2', state: 'replied', name: 'neon', finishedAt: 10 })
    ]
    const [turn] = projectChatTurns(items, options)
    expect(
      turn?.blocks.map((block) => (block.type === 'peer-card' ? block.item.itemId : block.type))
    ).toEqual(['pc-fable', 'pc-sol', 'prose', 'pc-neon', 'pc-ash', 'pc-other'])
  })

  it('offers Continue to lead on the card that finished last, wherever its peer started', () => {
    const items = [
      user('u1', '@@neon @@fable is this safe?'),
      card('pc-1', { askedBy: 'owner', state: 'failed', name: 'neon', finishedAt: 90 }),
      card('pc-2', { askedBy: 'owner', state: 'replied', reply: 'Safe.', finishedAt: 40 })
    ]
    const turn = projectChatTurns(items, options).at(-1)
    expect(
      turn?.blocks.map((block) =>
        block.type === 'peer-card' ? [block.item.itemId, block.continueToLead] : null
      )
    ).toEqual([
      ['pc-2', false],
      ['pc-1', true]
    ])
  })

  it('offers Continue to lead only on the last card of an owner consult a failed peer paused', () => {
    const items = [
      user('u1', '@@neon @@fable is this safe?'),
      card('pc-1', { askedBy: 'owner', state: 'replied', reply: 'Safe.', name: 'neon' }),
      card('pc-2', { askedBy: 'owner', state: 'failed' })
    ]
    const turn = projectChatTurns(items, options).at(-1)
    expect(
      turn?.blocks.map((block) => (block.type === 'peer-card' ? block.continueToLead : null))
    ).toEqual([false, true])
  })

  it('stops offering Continue to lead once the lead takes its turn, or while a peer still runs', () => {
    const resumed = projectChatTurns(
      [
        user('u1'),
        card('pc-1', { askedBy: 'owner', state: 'failed' }),
        row('turn-2', { kind: 'turn', turnId: 'turn-2', state: 'running' })
      ],
      options
    )
    const running = projectChatTurns(
      [
        user('u1'),
        card('pc-1', { askedBy: 'owner', state: 'failed' }),
        card('pc-2', { askedBy: 'owner', state: 'running', name: 'neon' })
      ],
      options
    )
    for (const turn of [resumed.at(-1), running.at(-1)]) {
      expect(turn?.blocks.some((block) => block.type === 'peer-card' && block.continueToLead)).toBe(
        false
      )
    }
  })

  it('opens a turn at an owner’s @@ cards that their late-journaled words then join', () => {
    const items = [
      user('u1'),
      reply('a1', 'Plan ready.'),
      card('pc-1', { askedBy: 'owner', state: 'running', name: 'neon' }),
      card('pc-2', { askedBy: 'owner', state: 'running' }),
      card('pc-1', { askedBy: 'owner', state: 'replied', name: 'neon' }, { revision: 2 }),
      card('pc-2', { askedBy: 'owner', state: 'replied' }, { revision: 2 }),
      user('u2', 'Is the flag safe?'),
      reply('a2', 'Both agree.')
    ]
    const turns = projectChatTurns(items, options)
    expect(turns.map((turn) => turn.user?.itemId ?? null)).toEqual(['u1', 'u2'])
    expect(turns[0]?.blocks.map((block) => block.type)).toEqual(['prose'])
    expect(turns[1]?.blocks.map((block) => block.type)).toEqual(['peer-card', 'peer-card', 'prose'])
  })

  it('leaves an owner’s message that does not match the waiting cards in a turn of its own', () => {
    const items = [
      card('pc-1', { askedBy: 'owner', state: 'running' }),
      user('u2', 'something else'),
      reply('a2', 'Sure.')
    ]
    const turns = projectChatTurns(items, options)
    expect(turns.map((turn) => turn.user?.itemId ?? null)).toEqual([null, 'u2'])
    expect(turns[1]?.blocks.map((block) => block.type)).toEqual(['prose'])
  })

  it('never offers Continue to lead on a consult the lead started', () => {
    const [turn] = projectChatTurns([user('u1'), card('pc-1', { state: 'failed' })], options)
    const block = turn?.blocks[0]
    expect(block?.type === 'peer-card' && block.continueToLead).toBe(false)
  })

  it('puts a debate’s controls on its newest round only', () => {
    const items = [
      user('u1'),
      round('r-1', 1, 'running'),
      reply('a1', 'Round one.'),
      round('r-2', 2, 'running')
    ]
    const [turn] = projectChatTurns(items, options)
    expect(
      turn?.blocks.flatMap((block) => (block.type === 'debate-round' ? [block.latest] : []))
    ).toEqual([false, true])
  })

  it('lays an open Open marker out as waiting on the owner, and a resolved one as a card', () => {
    const [open] = projectChatTurns([user('u1'), openPoint('open')], options)
    const [dismissed] = projectChatTurns(
      [user('u1'), openPoint('open'), openPoint('dismissed', { revision: 2 })],
      options
    )
    expect(open?.blocks.map(chatBlockRowKind)).toEqual([{ kind: 'pending-ask' }])
    expect(dismissed?.blocks.map(chatBlockRowKind)).toEqual([{ kind: 'card' }])
  })
})
