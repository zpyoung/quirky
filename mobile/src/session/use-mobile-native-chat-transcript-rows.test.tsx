import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../src/shared/native-chat-types'
import type { NativeChatSettledTurns } from '../../../src/shared/native-chat-turn-status'
import { useMobileNativeChatTurnDisclosure } from './use-mobile-native-chat-turn-disclosure'
import { Harness, Result, userMessage } from './use-mobile-native-chat-turn-disclosure.test-fixture'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../src/shared/agent-session-journal-types'
import { projectStructuredAgentSessionMessages } from '../../../src/shared/structured-agent-session-message-projection'
import { foldMobileNativeChatMessages } from './mobile-native-chat-render-data'

function PromptHarness({
  messages,
  isWorking = true,
  promptPending = false
}: {
  messages: readonly NativeChatMessage[]
  isWorking?: boolean
  promptPending?: boolean
}): React.JSX.Element {
  const disclosure = useMobileNativeChatTurnDisclosure({
    messages,
    enabled: true,
    isWorking,
    promptPending,
    scopeKey: 'host\0worktree\0tab-a'
  })
  return createElement(Result, { disclosure })
}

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
  return {
    id,
    role: 'reasoning',
    state: 'completed',
    blocks: [{ type: 'text', text: 'Considering the next step.' }],
    timestamp: null,
    source: 'transcript'
  }
}

function answer(id: string): NativeChatMessage {
  return {
    id,
    role: 'assistant',
    blocks: [{ type: 'text', text: 'Done.' }],
    timestamp: null,
    source: 'transcript'
  }
}

describe('how the structured lane draws its rows, as desktop does', () => {
  let renderer: ReactTestRenderer | null = null

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
  })

  function rows(messages: NativeChatMessage[], isWorking: boolean) {
    act(() => {
      renderer = create(createElement(Harness, { messages, enabled: true, isWorking }))
    })
    const { disclosure } = renderer!.root.findByType(Result).props
    return {
      disclosure,
      resolved: messages.map((message, index) => disclosure.resolveRow(index, message))
    }
  }

  it('draws tool rows and the thoughts between them as one run at its first row', () => {
    const messages = [userMessage('u1'), toolRow('a1'), thought('r1'), toolRow('a2'), answer('a3')]
    const { resolved } = rows(messages, true)
    expect(resolved[1]?.workRun?.map((member: NativeChatMessage) => member.id)).toEqual([
      'a1',
      'r1',
      'a2'
    ])
    expect(resolved.map((row) => row.joinsWorkRun === true)).toEqual([
      false,
      false,
      true,
      true,
      false
    ])
  })

  function settledRows(messages: NativeChatMessage[], settledTurns: NativeChatSettledTurns) {
    act(() => {
      renderer = create(
        createElement(Harness, { messages, enabled: true, isWorking: false, settledTurns })
      )
    })
    // Each read takes the latest render's resolver: a toggle re-renders the hook.
    const current = () => renderer!.root.findByType(Result).props.disclosure
    return {
      disclosure: current(),
      read: () => messages.map((message, index) => current().resolveRow(index, message))
    }
  }

  it('folds an earlier turn to its answer behind a stub until the reader opens it, and never the latest', () => {
    const messages = [
      userMessage('u1'),
      toolRow('a1'),
      answer('a2'),
      userMessage('u2'),
      toolRow('a3'),
      answer('a4')
    ]
    const { disclosure, read } = settledRows(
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

    act(() => disclosure.onToggleTurn('u1'))
    const opened = read()
    expect(opened.some((row) => row.foldedAway)).toBe(false)
    expect(opened[1]).toMatchObject({ turnKey: 'u1', turnExpanded: true })
  })

  it.each([false, true])(
    'keeps the between-turn rows clear of turn chrome (scoped: %s)',
    (scoped) => {
      const inTurn = scoped ? { kind: 'turn' as const, turnItemId: 't1' } : undefined
      const thread = scoped ? { kind: 'thread' as const } : undefined
      const peer = {
        handle: 'neon',
        sessionId: 'peer',
        terminalHandle: null,
        agent: null,
        name: null
      }
      const mention = (
        direction: 'incoming' | 'outgoing',
        pingId: string
      ): AgentJournalItemBody => ({
        kind: 'mention',
        direction,
        pingId,
        origin: direction === 'incoming' ? 'agent' : 'user',
        peer,
        text: pingId,
        hop: 0
      })
      const data: [string, AgentJournalItemBody, number, AgentJournalRenderItem['turnScope']?][] = [
        ['u1', { kind: 'message', role: 'user', blocks: userMessage('u1').blocks }, 1, thread],
        [
          't1',
          {
            kind: 'turn',
            turnId: 't1',
            userItemId: 'u1',
            state: 'completed',
            startedAt: 1,
            completedAt: 10
          },
          2,
          thread
        ],
        [
          'tool',
          { kind: 'tool-call', name: 'Read', input: { file_path: 'a.ts' }, state: 'completed' },
          3,
          inTurn
        ],
        ['inside', mention('outgoing', 'ping_inside'), scoped ? 10 : 9, inTurn],
        ['older-peer', { kind: 'status', text: '@neon replied: old text' }, 10, inTurn],
        [
          'answer',
          { kind: 'message', role: 'assistant', blocks: answer('answer').blocks },
          9,
          inTurn
        ],
        ['outgoing', mention('outgoing', 'ping_between'), 10, thread],
        ['incoming', mention('incoming', 'ping_reply'), 11],
        ['u2', { kind: 'message', role: 'user', blocks: userMessage('u2').blocks }, 12, thread]
      ]
      const items: AgentJournalRenderItem[] = data.map(
        ([itemId, body, observedAt, turnScope], index) => ({
          itemId,
          body,
          observedAt,
          sequence: index + 1,
          revision: 1,
          ...(turnScope ? { turnScope } : {})
        })
      )
      const messages = foldMobileNativeChatMessages(
        projectStructuredAgentSessionMessages(items, [], []),
        'claude'
      )
      act(() => {
        renderer = create(
          createElement(Harness, {
            messages,
            enabled: true,
            isWorking: true,
            turnJournal: { items, submissions: [] },
            settledTurns: new Map([['u1', { startedAt: 1, workedSeconds: 1 }]])
          })
        )
      })
      const disclosure: ReturnType<typeof useMobileNativeChatTurnDisclosure> =
        renderer!.root.findByType(Result).props.disclosure
      expect(disclosure.listMessages.map(({ id }) => id)).toEqual([
        'u1',
        'tool',
        'inside',
        'older-peer',
        'answer',
        'outgoing',
        'incoming',
        'u2'
      ])
      const byId = new Map(
        disclosure.listMessages.map((message, index) => [
          message.id,
          disclosure.resolveRow(index, message)
        ])
      )
      expect(byId.get('tool')).toMatchObject({ place: 'rail' })
      expect(byId.get('inside')).toMatchObject({ place: 'card' })
      expect(byId.get('older-peer')).toMatchObject({ place: 'card' })
      expect(byId.get('answer')).toMatchObject({ place: 'answer', turnEnding: 'answer' })
      for (const id of ['outgoing', 'incoming']) {
        const row = byId.get(id)
        expect(row).toMatchObject({ turnStatus: null, activeTurnIsWorking: false })
        expect(row?.place).toBeUndefined()
        expect(row?.turnEnding).toBeUndefined()
        expect(row?.turnKey).toBeUndefined()
      }
      expect(disclosure.liveFooter?.turnKey).toBe('u2')
    }
  )

  it('does not mark a standalone reply as working while the host is between turn records', () => {
    const item: AgentJournalRenderItem = {
      itemId: 'reply',
      revision: 1,
      sequence: 1,
      observedAt: 10,
      turnScope: { kind: 'thread' },
      body: {
        kind: 'mention',
        direction: 'incoming',
        origin: 'agent',
        pingId: 'ping_reply',
        peer: { handle: 'neon', sessionId: 'peer', terminalHandle: null, agent: null, name: null },
        text: 'Ready.',
        hop: 1
      }
    }
    const messages = projectStructuredAgentSessionMessages([item], [], [])
    act(() => {
      renderer = create(
        createElement(Harness, {
          messages,
          enabled: true,
          isWorking: true,
          turnJournal: { items: [item], submissions: [] }
        })
      )
    })
    const disclosure: ReturnType<typeof useMobileNativeChatTurnDisclosure> =
      renderer!.root.findByType(Result).props.disclosure
    expect(disclosure.listMessages.map(({ id }) => id)).toEqual(['reply'])
    expect(disclosure.resolveRow(0, messages[0]!)).toMatchObject({
      activeTurnIsWorking: false,
      turnStatus: null
    })
    expect(disclosure.liveFooter).toBeNull()
  })

  it('closes each turn with a footer on its last drawn row, copying the answer', () => {
    const messages = [userMessage('u1'), toolRow('a1'), answer('a2')]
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
    const messages = [userMessage('u1'), ...work, userMessage('u2'), answer('a9')]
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
    act(() => {
      renderer = create(
        createElement(PromptHarness, {
          messages: [userMessage('u1'), toolRow('a1')],
          promptPending
        })
      )
    })
    const { disclosure } = renderer!.root.findByType(Result).props
    expect(disclosure.liveFooter?.ending).toBe(ending)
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
  const marker: NativeChatMessage = {
    id: 'point-1',
    role: 'system',
    blocks: [{ type: 'text', text: 'Open: the renew holds the lock throughout' }],
    timestamp: null,
    source: 'transcript'
  }

  it.each([
    ['still open', 'waiting', ['open'] as const],
    ['dismissed since', 'running', ['open', 'dismissed'] as const]
  ])('an Open marker %s leaves its running turn %s, as on desktop', (_name, ending, states) => {
    act(() => {
      renderer = create(
        createElement(Harness, {
          messages: [userMessage('u1'), toolRow('a1'), marker],
          enabled: true,
          turnJournal: { items: openPoint(states), submissions: [] }
        })
      )
    })
    const { disclosure } = renderer!.root.findByType(Result).props
    expect(disclosure.liveFooter?.ending).toBe(ending)
  })
})
