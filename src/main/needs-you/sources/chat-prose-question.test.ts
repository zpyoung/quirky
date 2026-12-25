import { afterEach, describe, expect, it } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem,
  AgentJournalTurnLifecycle
} from '../../../shared/agent-session-journal-types'
import { structuredAgentSessionAgentStatus } from '../../../shared/structured-agent-session-agent-status'
import {
  projectStructuredAgentSessionStatus,
  projectStructuredAgentSessionStatusState
} from '../../../shared/structured-agent-session-projection'
import type { AgentSessionTurnCompletionEvent } from '../../../shared/agent-session-wire'
import { StructuredAgentSessionTurnCompletionFeed } from '../../native-chat/agent-session-wire/structured-agent-session-turn-completion-feed'
import { ChatPromptSource } from './chat-prompt'
import { sourceTestLedger } from './source-test-ledger.test-fixture'

const QUESTION = 'Which should I use?'
const REPLY = `I found a gap in the approved plan and paused before pushing.\n\n${QUESTION}\n\n- A (recommended): Refund only recorded charges.\n- B: Add a reservation method.\n\nAll 224 backend and 104 frontend tests passed, along with lint, format, and build checks. Nothing was pushed or merged.`

function item(
  itemId: string,
  sequence: number,
  body: AgentJournalItemBody
): AgentJournalRenderItem {
  return { itemId, sequence, revision: 1, observedAt: sequence * 100, body }
}

const USER = item('user-1', 1, {
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: 'Build the approved plan. Ask if it is wrong.' }]
})
const ANSWER = {
  ...item('reply-1', 3, {
    kind: 'message',
    role: 'assistant',
    blocks: [{ type: 'text', text: REPLY }]
  }),
  turnScope: { kind: 'turn', turnItemId: 'turn-row-1' } as const
}

function turn(fields: Partial<AgentJournalTurnLifecycle> = {}): AgentJournalRenderItem {
  return item('turn-row-1', 2, {
    kind: 'turn',
    turnId: 'turn-1',
    state: 'completed',
    outcome: 'success',
    completedAt: 700,
    ...fields
  })
}

const disposers: (() => void)[] = []
afterEach(() => {
  for (const dispose of disposers.splice(0)) {
    dispose()
  }
})

function setup(agent: string, workspaceKind: 'git-worktree' | 'folder') {
  const { ledger, dispose } = sourceTestLedger(() => 900)
  disposers.push(dispose)
  const source = new ChatPromptSource({
    ledger: () => ledger,
    readAgent: () => agent,
    now: () => 900
  })
  let items: AgentJournalRenderItem[] = []
  let cursor = { epoch: 'epoch-1', sequence: 0 }
  const journal = {
    cursor: () => cursor,
    item: (id: string) => items.find((row) => row.itemId === id) ?? null
  }
  const location = {
    executionHostId: 'local',
    workspaceId: 'workspace-1',
    workspaceKind,
    wslDistro: null
  } as const
  const feed = new StructuredAgentSessionTurnCompletionFeed({
    sessions: new Map([['session-1', { journal, params: { location } }]]),
    readStatusState: () => projectStructuredAgentSessionStatusState(items),
    now: () => 900
  })
  const events: AgentSessionTurnCompletionEvent[] = []
  feed.subscribe({
    id: 'needs-you',
    includePrompts: true,
    emit: (event) => events.push(event),
    onPrompts: (snapshot) => source.reconcile(snapshot)
  })
  return {
    ledger,
    feed,
    events,
    open: () => ledger.snapshot(),
    publish: (next: AgentJournalRenderItem[], epoch = cursor.epoch) => {
      items = next
      cursor = { epoch, sequence: cursor.sequence + 1 }
      const state = projectStructuredAgentSessionStatusState(items)
      expect(projectStructuredAgentSessionStatus(items)).toBe(state.summary.status)
      feed.observe('session-1')
      return state
    }
  }
}

describe('Chat final prose questions', () => {
  it.each([
    { agent: 'pi-bolt', workspaceKind: 'git-worktree' as const },
    { agent: 'claude', workspaceKind: 'folder' as const },
    { agent: 'codex', workspaceKind: 'folder' as const }
  ])(
    'counts a $agent question in a $workspaceKind chat until you reply',
    ({ agent, workspaceKind }) => {
      const h = setup(agent, workspaceKind)
      h.publish([USER, turn({ state: 'running', outcome: undefined, completedAt: undefined })])
      h.publish([
        USER,
        turn({ state: 'running', outcome: undefined, completedAt: undefined }),
        ANSWER
      ])
      expect(h.open()).toEqual([])
      const state = h.publish([USER, turn(), ANSWER])

      expect(state).toMatchObject({
        summary: {
          status: 'attention',
          statusStartedAt: 700,
          lastAssistantMessage:
            'I found a gap in the approved plan and paused before pushing. Which should I use? - A (recommended): Refund only recorded charges. - B: Add a reservation method. All 224 backend and 104 frontend tests'
        },
        latestRequest: { turnState: 'completed', outcome: 'success' },
        owesWork: false,
        pendingPromptIds: ['reply-1']
      })
      expect(structuredAgentSessionAgentStatus({ status: 'attention' }).state).toBe('blocked')
      expect(h.open()).toEqual([
        expect.objectContaining({
          holdKey: 'chat:session-1:reply-1',
          title:
            'Which should I use? A (recommended): Refund only recorded charges; B: Add a reservation method',
          context: REPLY,
          source: expect.objectContaining({
            kind: 'chat-prose-question',
            chatPrompt: { epoch: 'epoch-1', revision: 1 }
          }),
          counted: true,
          answerShape: 'none',
          blocked: true
        })
      ])
      expect(h.open()[0]?.answerOptions).toBeUndefined()
      expect(h.open()[0]?.command).toBeUndefined()
      expect(h.events).toEqual([
        expect.objectContaining({
          type: 'prompt',
          prompt: expect.objectContaining({ promptId: 'reply-1' })
        })
      ])

      const originalId = h.open()[0]?.id
      h.publish([USER, turn(), ANSWER])
      expect(h.open()[0]?.id).toBe(originalId)
      expect(h.events).toHaveLength(1)
      const resumed = h.publish([
        USER,
        turn(),
        ANSWER,
        item('user-2', 4, {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: 'Use A.' }]
        })
      ])
      expect(resumed.pendingPromptIds).toEqual([])
      expect(h.open()).toEqual([])
      expect(h.ledger.recent(900)[0]?.resolution).toMatchObject({
        by: 'you',
        surface: 'chat',
        reason: 'answered'
      })
    }
  )

  it('restores an unanswered reply silently and withdraws it only while the host has released the chat', () => {
    const h = setup('pi-bolt', 'folder')
    h.publish([USER, turn(), ANSWER])
    expect(h.open()).toHaveLength(1)
    expect(h.events).toEqual([])
    h.feed.forget('session-1')
    expect(h.open()).toEqual([])
    expect(h.ledger.recent(900)[0]?.resolution).toMatchObject({ by: 'source', reason: 'withdrawn' })
    h.publish([USER, turn(), ANSWER])
    expect(h.open()).toHaveLength(1)
  })

  it('keeps a question you stopped ended when the chat reopens, until the agent asks again', () => {
    const h = setup('pi-bolt', 'folder')
    const stopAndReopen = (rows: AgentJournalRenderItem[]) => {
      h.ledger.resolve(h.open()[0]!.holdKey, {
        by: 'you',
        surface: 'desktop',
        reason: 'withdrawn',
        at: 900
      })
      h.feed.forget('session-1')
      h.publish(rows)
    }
    h.publish([USER, turn(), ANSWER])
    const stopped = h.open()[0]?.id
    stopAndReopen([USER, turn(), ANSWER])
    expect(h.open()).toEqual([])
    expect(h.ledger.recent(900).map(({ id }) => id)).toEqual([stopped])

    const revised = { ...ANSWER, revision: 2 }
    h.publish([USER, turn(), revised])
    expect(h.open()[0]?.source.chatPrompt).toEqual({ epoch: 'epoch-1', revision: 2 })
    stopAndReopen([USER, turn(), revised])
    expect(h.open()).toEqual([])

    h.publish([USER, turn(), { ...ANSWER, itemId: 'reply-2', sequence: 4 }])
    expect(h.open()).toEqual([expect.objectContaining({ holdKey: 'chat:session-1:reply-2' })])
  })

  it('reconciles revised prose and new epochs by the actual message identity', () => {
    const h = setup('pi-bolt', 'folder')
    h.publish([USER, turn(), ANSWER])
    const originalId = h.open()[0]?.id
    h.publish([USER, turn(), { ...ANSWER, revision: 2 }])
    expect(h.open()[0]?.id).not.toBe(originalId)
    expect(h.open()[0]?.source.chatPrompt).toEqual({ epoch: 'epoch-1', revision: 2 })
    h.publish([USER, turn(), ANSWER], 'epoch-2')
    expect(h.open()[0]?.source.chatPrompt).toEqual({ epoch: 'epoch-2', revision: 1 })
    h.publish(
      [
        USER,
        turn(),
        item('reply-1', 3, {
          kind: 'message',
          role: 'assistant',
          blocks: [{ type: 'text', text: 'Implemented A.' }]
        })
      ],
      'epoch-2'
    )
    expect(h.open()).toEqual([])
  })

  it.each([
    { state: 'running' as const, outcome: undefined },
    { state: 'completed' as const, outcome: undefined },
    { state: 'completed' as const, outcome: 'failure' as const },
    { state: 'completed' as const, outcome: 'cancellation' as const },
    { state: 'interrupted' as const, outcome: undefined },
    { state: 'unverifiable' as const, outcome: undefined },
    { state: 'completed' as const, outcome: 'superseded' as const }
  ])('never turns a $state/$outcome question into a successful wait', (fields) => {
    const h = setup('pi-bolt', 'folder')
    const state = h.publish([USER, turn(fields), ANSWER])
    expect(state.pendingPromptIds).toEqual([])
    expect(h.open()).toEqual([])
  })

  it('ignores child replies and does not revive a question when later root work answered it', () => {
    const h = setup('pi-bolt', 'folder')
    const child = { ...ANSWER, itemId: 'child-reply', agentId: 'child-1' }
    h.publish([USER, turn(), child])
    expect(h.open()).toEqual([])
    h.publish([USER, turn(), ANSWER, child])
    expect(h.open()).toHaveLength(1)
    h.publish([
      USER,
      turn(),
      ANSWER,
      item('tool-1', 4, {
        kind: 'tool-call',
        name: 'bash',
        input: 'implement A',
        state: 'completed'
      })
    ])
    expect(h.open()).toEqual([])
    h.publish([USER, turn(), { ...ANSWER, turnScope: { kind: 'turn', turnItemId: 'older-turn' } }])
    expect(h.open()).toEqual([])
  })

  it.each([undefined, { kind: 'thread' as const }])(
    'never borrows a newer turn verdict for an older unscoped reply: %j',
    (turnScope) => {
      const h = setup('pi-bolt', 'folder')
      const reply = { ...ANSWER, turnScope }
      h.publish([USER, turn(), reply])
      expect(h.open()).toHaveLength(1)
      h.publish([
        USER,
        turn({ outcome: 'failure' }),
        reply,
        item('turn-row-2', 4, {
          kind: 'turn',
          turnId: 'turn-2',
          state: 'completed',
          outcome: 'success'
        })
      ])
      expect(h.open()).toEqual([])
    }
  )

  it('keeps a choice visible when Pi journals its question, options and checks separately', () => {
    const h = setup('pi-bolt', 'folder')
    const reply = (id: string, sequence: number, text: string): AgentJournalRenderItem => ({
      ...item(id, sequence, {
        kind: 'message',
        role: 'assistant',
        blocks: [{ type: 'text', text }]
      }),
      turnScope: { kind: 'turn', turnItemId: 'turn-row-1' }
    })
    const rows = [
      USER,
      turn(),
      reply('question-text', 3, QUESTION),
      reply('options-text', 4, '- A: Refund recorded charges.\n- B: Add a reservation method.'),
      reply('checks-text', 5, 'All tests passed.')
    ]
    expect(h.publish(rows).pendingPromptIds).toEqual(['question-text'])
    expect(h.open()).toEqual([
      expect.objectContaining({ holdKey: 'chat:session-1:question-text', title: QUESTION })
    ])
    h.publish([...rows, reply('decision-text', 6, 'I chose A and implemented it.')])
    expect(h.open()).toEqual([])
  })

  it('keeps a native pending question authoritative instead of duplicating its prose', () => {
    const h = setup('pi-bolt', 'folder')
    const native = item('question-1', 4, {
      kind: 'question',
      question: QUESTION,
      options: [
        { id: 'a', label: 'A' },
        { id: 'b', label: 'B' }
      ],
      resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
    })
    h.publish([USER, turn(), ANSWER, native])
    expect(h.open()).toEqual([
      expect.objectContaining({ holdKey: 'chat:session-1:question-1', answerShape: 'options' })
    ])
    if (native.body.kind !== 'question') {
      throw new Error('Expected a native question')
    }
    const answered = {
      ...native,
      revision: 2,
      body: {
        ...native.body,
        resolution: {
          state: 'resolved' as const,
          selectedOptionId: 'a',
          resolvedBy: 'you',
          resolvedAt: 900
        }
      }
    }
    expect(h.publish([USER, turn(), ANSWER, answered]).pendingPromptIds).toEqual([])
    expect(h.open()).toEqual([])
  })
})
