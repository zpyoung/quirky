import { act } from 'react-test-renderer'
import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../src/shared/agent-session-journal-types'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import type { NativeChatSettledTurns } from '../../../src/shared/native-chat-turn-status'
import { mountDisclosure, textRow } from './mobile-native-chat-turn-disclosure-mount.test-fixture'

const userRow = (id: string) => textRow('user', id)
const answer = (id: string) => textRow('assistant', id, 'Done.')

function toolRow(id: string): NativeChatMessage {
  return {
    id,
    role: 'assistant',
    blocks: [{ type: 'tool-call', name: 'Bash', input: { command: id }, state: 'completed' }],
    timestamp: null,
    source: 'transcript'
  }
}

function thought(id: string): NativeChatMessage {
  return { ...textRow('reasoning', id, 'Considering the next step.'), state: 'completed' }
}

describe('how the structured lane draws its rows, as desktop does', () => {
  it('draws tool rows and the thoughts between them as one run at its first row', () => {
    const messages = [userRow('u1'), toolRow('a1'), thought('r1'), toolRow('a2'), answer('a3')]
    const resolved = mountDisclosure({ messages, enabled: true }).rows(messages)
    expect(resolved[1]?.workRun?.map((member) => member.id)).toEqual(['a1', 'r1', 'a2'])
    expect(resolved.map((row) => row.joinsWorkRun === true)).toEqual([
      false,
      false,
      true,
      true,
      false
    ])
  })

  function settledRows(messages: NativeChatMessage[], settledTurns: NativeChatSettledTurns) {
    const view = mountDisclosure({ messages, enabled: true, isWorking: false, settledTurns })
    // Each read takes the latest render's resolver: a toggle re-renders the hook.
    return { view, read: () => view.rows(messages) }
  }

  it('folds an earlier turn to its answer behind a stub until the reader opens it, and never the latest', () => {
    const messages = [
      userRow('u1'),
      toolRow('a1'),
      answer('a2'),
      userRow('u2'),
      toolRow('a3'),
      answer('a4')
    ]
    const { view, read } = settledRows(
      messages,
      new Map([
        ['u1', { startedAt: 0, workedSeconds: 3 }],
        ['u2', { startedAt: 0, workedSeconds: 2 }]
      ])
    )
    const settled = read()
    expect(settled.map((row) => row.foldedAway === true)).toEqual([
      false,
      true,
      false,
      false,
      false,
      false
    ])
    expect(settled.map((row) => row.place)).toEqual([
      undefined,
      'rail',
      'answer',
      undefined,
      'rail',
      'answer'
    ])
    expect(settled[1]).toMatchObject({ turnKey: 'u1', turnStubLabel: '1 tool run' })
    expect(settled.filter((row) => row.turnKey !== undefined)).toHaveLength(1)

    act(() => view.disclosure.onToggleTurn('u1'))
    const opened = read()
    expect(opened.some((row) => row.foldedAway)).toBe(false)
    expect(opened[1]).toMatchObject({ turnKey: 'u1', turnExpanded: true })
  })

  it('closes each turn with a footer on its last drawn row, copying the answer', () => {
    const messages = [userRow('u1'), toolRow('a1'), answer('a2')]
    const { read } = settledRows(messages, new Map([['u1', { startedAt: 0, workedSeconds: 3 }]]))
    const resolved = read()
    expect(resolved.map((row) => row.turnEnding)).toEqual([undefined, undefined, 'answer'])
    expect(resolved[2]).toMatchObject({
      turnCopyText: 'Done.',
      turnStatus: { workedSeconds: 3 }
    })
  })

  it.each([
    ['has no reply', [toolRow('a1')], undefined, 'no-reply'],
    ['was stopped', [toolRow('a1'), answer('a2')], 'cancellation', 'stopped'],
    ['failed', [toolRow('a1'), answer('a2')], 'failure', 'failed']
  ] as const)('never folds a turn that %s', (_name, work, verdict, ending) => {
    const messages = [userRow('u1'), ...work, userRow('u2'), answer('a9')]
    const { read } = settledRows(
      messages,
      new Map([
        ['u1', { startedAt: 0, workedSeconds: 3, ...(verdict ? { verdict } : {}) }],
        ['u2', { startedAt: 0, workedSeconds: 2 }]
      ])
    )
    const resolved = read()
    expect(resolved.some((row) => row.foldedAway || row.turnKey !== undefined)).toBe(false)
    expect(resolved[work.length]?.turnEnding).toBe(ending)
  })

  it.each([
    ['a prompt is pending', true, 'waiting'],
    ['no prompt is pending', false, 'running']
  ] as const)('ends the running latest turn as %s', (_name, promptPending, ending) => {
    const view = mountDisclosure({
      messages: [userRow('u1'), toolRow('a1')],
      enabled: true,
      promptPending
    })
    expect(view.disclosure.liveFooter?.ending).toBe(ending)
  })

  function openPoint(revisions: readonly ('open' | 'dismissed')[]): AgentJournalRenderItem[] {
    return revisions.map((state, index) => ({
      itemId: 'point-1',
      revision: index + 1,
      sequence: index + 10,
      observedAt: 1,
      body: {
        kind: 'open-point',
        openPointId: 'p1',
        peerName: 'neon',
        text: 'the renew holds the lock throughout',
        source: 'lead',
        sourceItemId: null,
        state,
        resolvedAt: null,
        deliveredToLead: false
      }
    }))
  }

  // the projection draws a consult item as a system row carrying the item's id
  const marker = textRow('system', 'point-1', 'Open: the renew holds the lock throughout')

  it.each([
    ['still open', 'waiting', ['open'] as const],
    ['dismissed since', 'running', ['open', 'dismissed'] as const]
  ])('an Open marker %s leaves its running turn %s, as on desktop', (_name, ending, states) => {
    const view = mountDisclosure({
      messages: [userRow('u1'), toolRow('a1'), marker],
      enabled: true,
      turnJournal: { items: openPoint(states), submissions: [] }
    })
    expect(view.disclosure.liveFooter?.ending).toBe(ending)
  })
})
