// A message sent while the turn ahead is still opening waits after that turn's live status.
// The list is built as the phone's view builds it: host rows plus its own echo of accepted sends.

import { describe, expect, it } from 'vitest'
import { agentSessionFailureFact } from '../../../src/shared/agent-session-failure'
import { agentSessionFailureWords } from '../../../src/shared/agent-session-failure-words'
import { agentJournalSubmissionKey } from '../../../src/shared/agent-session-journal-item-key'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../src/shared/agent-session-journal-types'
import { nativeChatTurnMembership } from '../../../src/shared/native-chat-turn-membership'
import {
  projectStructuredAgentSessionMessages,
  type StructuredAgentSessionOptimisticMessage
} from '../../../src/shared/structured-agent-session-message-projection'
import {
  buildMobileNativeChatTransientData,
  foldMobileNativeChatMessages
} from './mobile-native-chat-render-data'
import { mountHook } from '../test-support/mounted-react'
import { useMobileNativeChatTurnDisclosure } from './use-mobile-native-chat-turn-disclosure'

const NOW = 100_000
const FIRST = agentJournalSubmissionKey('first')
const SECOND = agentJournalSubmissionKey('second')
const B = agentJournalSubmissionKey('b')

function item(
  itemId: string,
  sequence: number,
  body: AgentJournalItemBody
): AgentJournalRenderItem {
  return {
    itemId,
    revision: 0,
    sequence,
    observedAt: sequence,
    body,
    turnScope: { kind: 'thread' }
  }
}

const userMessage = (id: string, sequence: number) =>
  item(agentJournalSubmissionKey(id), sequence, {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: id }]
  })

function submission(
  clientMessageId: string,
  overrides: Partial<AgentJournalSubmission> = {}
): AgentJournalSubmission {
  return {
    clientMessageId,
    fence: 1,
    payloadFingerprint: clientMessageId,
    dispatchState: 'pending',
    providerItemId: null,
    reason: null,
    submittedAt: NOW,
    resolvedAt: null,
    handoverRecorded: true,
    ...overrides
  }
}

/** "first" handed over (row 5) with no turn record yet: its turn opens. */
const openingItems = [userMessage('first', 5)]
const first = submission('first', { acceptedSequence: 3, handedOverAt: NOW })
const openingSubmissions = [first]

/** The first send's turn record, written as its turn opens; Codex names its own provider key. */
const FIRST_TURN_PROVIDER_KEY = 'codex:thread:turn-first:0'
const firstTurnOpened = item('turn-first', 6, {
  kind: 'turn',
  turnId: 'turn-first',
  state: 'running',
  userItemId: FIRST_TURN_PROVIDER_KEY,
  startedAt: NOW
})

type Disclosure = ReturnType<typeof useMobileNativeChatTurnDisclosure>

/** The phone's own record of a send the host accepted, as its send seam makes it. */
function echo(
  clientMessageId: string,
  sentWhileStopping = false
): StructuredAgentSessionOptimisticMessage {
  return {
    clientMessageId,
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: clientMessageId }] },
    queuedAt: NOW,
    ...(sentWhileStopping ? { sentWhileStopping: true as const } : {})
  }
}

type Frame = {
  items: AgentJournalRenderItem[]
  submissions: AgentJournalSubmission[]
  stopping: boolean
  optimistic: StructuredAgentSessionOptimisticMessage[]
}

function useFrameDisclosure({ items, submissions, stopping, optimistic }: Frame): Disclosure {
  const messages = projectStructuredAgentSessionMessages(items, optimistic, submissions)
  const { data } = buildMobileNativeChatTransientData({
    messages,
    folded: foldMobileNativeChatMessages(messages, 'claude'),
    streaming: null,
    pending: []
  })
  return useMobileNativeChatTurnDisclosure({
    messages: data,
    enabled: true,
    isWorking: true,
    workingStartedAt: NOW,
    turnJournal: { items, submissions },
    stopping,
    scopeKey: 'host\0worktree\0tab-a'
  })
}

/** One phone screen; each call is its next commit. */
function mountPhone() {
  let hook: ReturnType<typeof mountHook<Frame, Disclosure>> | undefined
  return function frame(
    items: AgentJournalRenderItem[],
    submissions: AgentJournalSubmission[],
    stopping = false,
    optimistic: StructuredAgentSessionOptimisticMessage[] = []
  ): { listed: string[]; waiting: string[]; liveOn: string | undefined } {
    const props = { items, submissions, stopping, optimistic }
    if (hook) {
      hook.rerender(props)
    } else {
      hook = mountHook(useFrameDisclosure, props)
    }
    const disclosure = hook.current
    const listed = disclosure.listMessages.map((message) => message.id)
    const liveTurn = disclosure.liveFooter?.turnKey
    return {
      listed,
      waiting: disclosure.waitingRows.map(({ item: row }) => row.id),
      liveOn: liveTurn !== undefined && listed.includes(liveTurn) ? liveTurn : undefined
    }
  }
}

describe('a message sent while the turn ahead is still opening, on the phone', () => {
  // Accepted at a row above the first send's handover, yet still drawn after its live status.
  it('keeps a queued send waiting after the live status', () => {
    const frame = mountPhone()
    expect(
      frame(
        [...openingItems, userMessage('second', 4)],
        [...openingSubmissions, submission('second', { acceptedSequence: 4 })]
      )
    ).toEqual({
      listed: [FIRST],
      waiting: [SECOND],
      liveOn: FIRST
    })
  })

  // Its echo of a send the host accepted, before that send's row reaches the phone.
  it('keeps its own echo of an accepted send waiting after the live status, Stopping or not', () => {
    const frame = mountPhone()
    for (const stopping of [false, true]) {
      expect(frame(openingItems, openingSubmissions, stopping, [echo('second', stopping)])).toEqual(
        {
          listed: [FIRST],
          waiting: [SECOND],
          liveOn: FIRST
        }
      )
    }
    // While Stopping, sent after a queued B the Stop holds.
    expect(
      frame(
        [...openingItems, userMessage('b', 4)],
        [...openingSubmissions, submission('b', { acceptedSequence: 4 })],
        true,
        [echo('second', true)]
      ).waiting
    ).toEqual([B, SECOND])
  })

  // Taken back, B stays where it was sent with its stop row: listed after the live turn, no longer
  // waiting.
  it('lists B after the live turn when a Stop takes it back, never above the live status', () => {
    const frame = mountPhone()
    const queued = [...openingItems, userMessage('b', 4)]
    const stopping = frame(
      queued,
      [...openingSubmissions, submission('b', { acceptedSequence: 4 })],
      true
    )
    expect(stopping.waiting).toEqual([B])
    expect(stopping.listed).toEqual([FIRST])

    const withdrawn = submission('b', {
      acceptedSequence: 4,
      dispatchState: 'rejected',
      resolvedAt: NOW + 200,
      ...agentSessionFailureWords(agentSessionFailureFact('cancelled'), { surface: 'rejection' })
    })
    expect(frame(queued, [...openingSubmissions, withdrawn], true)).toEqual({
      listed: [FIRST, B, `stopped-before-start:${B}`],
      waiting: [],
      liveOn: FIRST
    })
  })

  const echoed = (sent: AgentJournalSubmission): AgentJournalSubmission => ({
    ...sent,
    dispatchState: 'accepted',
    providerItemId: FIRST_TURN_PROVIDER_KEY,
    resolvedAt: NOW + 20
  })
  // Once the turn ahead runs it takes a send within moments, so the echo stays put; one made while
  // Stopping waits for the turn being stopped, as on the desktop.
  it('draws its echo after a running turn, and waits behind it only when sent while Stopping', () => {
    const frame = mountPhone()
    const running = [...openingItems, firstTurnOpened]
    const after = {
      listed: [FIRST, SECOND],
      waiting: [],
      liveOn: FIRST
    }
    expect(frame(running, [echoed(first)], false, [echo('second')])).toEqual(after)
    // Sent before the Stop: it stays where it is.
    expect(frame(running, [echoed(first)], true, [echo('second')])).toEqual(after)
    expect(frame(running, [echoed(first)], true, [echo('second', true)])).toEqual({
      listed: [FIRST],
      waiting: [SECOND],
      liveOn: FIRST
    })
  })

  it('opens a turn of its own with its echo once the turn ahead has ended', () => {
    const ended = [
      ...openingItems,
      item('turn-first', 6, {
        kind: 'turn',
        turnId: 'turn-first',
        state: 'completed',
        userItemId: FIRST_TURN_PROVIDER_KEY,
        startedAt: NOW
      })
    ]
    const messages = projectStructuredAgentSessionMessages(ended, [echo('second')], [echoed(first)])
    const { turnKeys } = nativeChatTurnMembership(messages, {
      items: ended,
      submissions: [echoed(first)]
    })
    expect(messages.map((message) => message.id)).toEqual([FIRST, SECOND])
    expect(turnKeys[1]).toBe(SECOND)
    expect(turnKeys[0]).not.toBe(turnKeys[1])
  })

  // Handed over as a steer once the turn opened (row 8).
  const steered = [
    ...openingItems,
    firstTurnOpened,
    { ...userMessage('second', 8), turnScope: { kind: 'turn' as const, turnItemId: 'turn-first' } }
  ]

  /** One frame per commit: "second" is listed in the turn it lands in, after "first", and the live
   *  status stays on "first". */
  function walkTurnOpening(steps: [AgentJournalRenderItem[], AgentJournalSubmission[]][]): void {
    const frame = mountPhone()
    for (const step of steps) {
      expect(frame(...step)).toEqual({
        listed: [FIRST, SECOND],
        waiting: [],
        liveOn: FIRST
      })
    }
  }

  it('lists it in the turn ahead at every step of the turn opening, even with the steer echoed first', () => {
    const handedOver = submission('second', { acceptedSequence: 7, handedOverAt: NOW + 10 })
    walkTurnOpening([
      // Recorded after the turn record, not yet handed over.
      [
        [...openingItems, firstTurnOpened, userMessage('second', 7)],
        [first, submission('second', { acceptedSequence: 7 })]
      ],
      [steered, [first, handedOver]],
      // Codex echoes the steer before the send that opened the turn, then that send.
      [steered, [first, echoed(handedOver)]],
      [steered, [echoed(first), echoed(handedOver)]]
    ])
  })

  // Two messages queued behind /compact, or sent while Stopping: "second" is accepted above the
  // first send's handover, and the first send's turn record lands before "second" is handed over.
  it('lists it in the turn ahead at every step when it was accepted above the first send', () => {
    const queuedAbove = [userMessage('second', 4), ...openingItems, firstTurnOpened]
    const queued = submission('second', { acceptedSequence: 4 })
    const handedOver = { ...queued, handedOverAt: NOW + 10 }
    walkTurnOpening([
      [queuedAbove, [first, queued]],
      // The first send echoes while "second" is still queued.
      [queuedAbove, [echoed(first), queued]],
      [steered, [first, handedOver]],
      [steered, [first, echoed(handedOver)]],
      [steered, [echoed(first), echoed(handedOver)]]
    ])
  })
})
