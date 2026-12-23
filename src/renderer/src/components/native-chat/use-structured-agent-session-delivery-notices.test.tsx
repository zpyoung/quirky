// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../shared/agent-session-journal-types'
import { DISPATCH_REJECTED_CANCELLED } from '../../../../shared/structured-agent-session-dispatch-rejection'
import { useStructuredAgentSessionDeliveryNotices } from './use-structured-agent-session-delivery-notices'
import type { StructuredAgentSessionPendingSend } from './structured-agent-session-pending-sends'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const EMPTY: never[] = []
const RUNNING: AgentJournalRenderItem[] = [
  {
    itemId: 'turn-1',
    revision: 1,
    sequence: 1,
    observedAt: 1,
    body: {
      kind: 'turn',
      turnId: 'turn-1',
      state: 'running',
      userItemId: 'quirky:first',
      startedAt: 1
    }
  }
]

function rejected(
  clientMessageId: string,
  kind: 'hostRestarted' | 'notDelivered'
): AgentJournalSubmission {
  return {
    clientMessageId,
    fence: 1,
    payloadFingerprint: clientMessageId,
    dispatchState: 'rejected',
    providerItemId: null,
    reason: null,
    rejection: { kind },
    submittedAt: 1,
    resolvedAt: 2
  }
}

function accepted(clientMessageId: string): AgentJournalSubmission {
  return {
    clientMessageId,
    fence: 1,
    payloadFingerprint: clientMessageId,
    dispatchState: 'accepted',
    providerItemId: `provider-${clientMessageId}`,
    reason: null,
    submittedAt: 3,
    resolvedAt: 4
  }
}

function withdrawn(clientMessageId: string): AgentJournalSubmission {
  return {
    clientMessageId,
    fence: 1,
    payloadFingerprint: clientMessageId,
    dispatchState: 'rejected',
    providerItemId: null,
    reason: DISPATCH_REJECTED_CANCELLED,
    rejection: { kind: 'cancelled' },
    submittedAt: 1,
    resolvedAt: 2
  }
}

// A Stop's withdrawn message draws no row, so a chat that has one rebuilds no notice per batch.
it('keeps the same notices across batches in a chat whose only rejection a Stop withdrew', () => {
  const { result, rerender } = renderHook(
    ({ submissions }: { submissions: readonly AgentJournalSubmission[] }) =>
      useStructuredAgentSessionDeliveryNotices({
        pending: EMPTY,
        submissions,
        journalItems: EMPTY,
        agentName: 'Claude'
      }),
    { initialProps: { submissions: [withdrawn('stopped')] } }
  )
  const first = result.current

  rerender({ submissions: [withdrawn('stopped')] })

  expect(result.current).toBe(first)
  expect(result.current.size).toBe(0)
})

function renderNotices(
  submissions: readonly AgentJournalSubmission[],
  journalItems: readonly AgentJournalRenderItem[] = EMPTY
) {
  return renderHook(
    ({ submissions: current }: { submissions: readonly AgentJournalSubmission[] }) =>
      useStructuredAgentSessionDeliveryNotices({
        pending: EMPTY,
        submissions: current,
        journalItems,
        agentName: 'Claude'
      }),
    { initialProps: { submissions } }
  )
}

// A batch for another message rebuilds the journal's rows; the rows already marked not sent keep
// the same notices, so no row wrapper re-renders.
it('keeps the same notices when a batch leaves every not-sent message as it was', () => {
  const { result, rerender } = renderNotices([rejected('lost', 'hostRestarted')])
  const first = result.current
  expect(first.size).toBe(1)

  rerender({ submissions: [rejected('lost', 'hostRestarted'), accepted('next')] })

  expect(result.current).toBe(first)
})

it('replaces the local sending notice when the host records a pending handover', () => {
  const send: StructuredAgentSessionPendingSend = {
    clientMessageId: 'steer',
    sessionId: 'session-1',
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Stop the command' }] },
    previewUris: [],
    queuedAt: 1,
    phase: 'sending',
    issued: true
  }
  const submissions: readonly AgentJournalSubmission[] = []
  const { result, rerender } = renderHook(
    ({ submissions }: { submissions: readonly AgentJournalSubmission[] }) =>
      useStructuredAgentSessionDeliveryNotices({
        pending: [send],
        submissions,
        journalItems: RUNNING,
        agentName: 'Claude'
      }),
    { initialProps: { submissions } }
  )
  expect(result.current.get('quirky:steer')).toEqual({ sending: true })

  rerender({
    submissions: [
      { ...accepted('steer'), dispatchState: 'pending', providerItemId: null, resolvedAt: null }
    ]
  })

  expect(result.current.get('quirky:steer')).toEqual({ waiting: true })
})

it('keeps a pending acknowledgement visible across batches and clears it on acceptance', () => {
  const pending: AgentJournalSubmission = {
    ...accepted('steer'),
    dispatchState: 'pending',
    providerItemId: null,
    resolvedAt: null,
    handoverRecorded: true,
    handedOverAt: 3
  }
  const { result, rerender } = renderNotices([pending], RUNNING)
  const waiting = result.current
  expect(waiting.get('quirky:steer')).toEqual({ waiting: true })

  rerender({ submissions: [{ ...pending }] })
  expect(result.current).toBe(waiting)

  rerender({ submissions: [accepted('steer')] })
  expect(result.current.size).toBe(0)
})

it('does not show command-boundary feedback while a new turn waits for its first event', () => {
  vi.useFakeTimers()
  const submission = {
    ...accepted('first'),
    dispatchState: 'pending' as const,
    handoverRecorded: true as const,
    handedOverAt: 3
  }
  const { result } = renderNotices([submission], RUNNING)
  expect(result.current.size).toBe(0)
  act(() => vi.advanceTimersByTime(10_000))
  expect(result.current.size).toBe(0)
})

it('delays ambiguous old-host feedback on the local clock, even across streaming batches', () => {
  vi.useFakeTimers()
  const submission = {
    ...accepted('legacy'),
    dispatchState: 'pending' as const,
    submittedAt: Date.now() + 60_000
  }
  const { result, rerender } = renderNotices([submission])
  expect(result.current.size).toBe(0)
  act(() => vi.advanceTimersByTime(2_000))
  rerender({ submissions: [{ ...submission }] })
  expect(result.current.size).toBe(0)
  act(() => vi.advanceTimersByTime(1_000))
  expect(result.current.get('quirky:legacy')).toEqual({ waiting: true })
  rerender({ submissions: [accepted('legacy')] })
  expect(result.current.size).toBe(0)
})

it('keeps the notice of a row that did not change when another one does', () => {
  const { result, rerender } = renderNotices([rejected('lost', 'hostRestarted')])
  const lost = result.current.get('quirky:lost')

  rerender({
    submissions: [rejected('lost', 'hostRestarted'), rejected('other', 'notDelivered')]
  })

  expect(result.current.size).toBe(2)
  expect(result.current.get('quirky:lost')).toBe(lost)
})
