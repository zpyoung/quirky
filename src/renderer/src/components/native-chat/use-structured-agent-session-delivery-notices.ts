import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../shared/agent-session-journal-types'
import { dispatchWasWithdrawn } from '../../../../shared/structured-agent-session-dispatch-rejection'
import { structuredAgentSessionCommandItemIds } from '../../../../shared/structured-agent-session-message-projection'
import {
  structuredAgentSessionDeliveryNotices,
  structuredAgentSessionPendingSteer,
  type NativeChatDeliveryNotice
} from './structured-agent-session-delivery-notices'
import type { StructuredAgentSessionPendingSend } from './structured-agent-session-pending-sends'
import { useStructuredAgentSessionStartFailureFacts } from './use-structured-agent-session-start-failure-facts'
import type { AgentSessionFailureFact } from '../../../../shared/agent-session-failure'

const NO_SUBMISSIONS: readonly AgentJournalSubmission[] = []

/** The structured chat's delivery notices, by the message id each row renders under. */
export function useStructuredAgentSessionDeliveryNotices(args: {
  pending: readonly StructuredAgentSessionPendingSend[]
  submissions: readonly AgentJournalSubmission[]
  journalItems: readonly AgentJournalRenderItem[]
  agentName: string
  startFailures?: readonly AgentSessionFailureFact[]
}): ReadonlyMap<string, NativeChatDeliveryNotice> {
  const { agentName, pending, submissions } = args
  const hasRejected = submissions.some(
    (submission) => submission.dispatchState === 'rejected' && !dispatchWasWithdrawn(submission)
  )
  const hasPending = submissions.some((submission) => submission.dispatchState === 'pending')
  const journalRows = hasRejected || hasPending ? submissions : NO_SUBMISSIONS
  const loadedFailures = useStructuredAgentSessionStartFailureFacts(
    args.journalItems,
    hasRejected && args.startFailures === undefined
  )
  const startFailures = args.startFailures ?? loadedFailures
  const commandItemIds = useCommandItemIds(args.journalItems, hasRejected)
  const delayedLegacyMessageIds = useDelayedLegacyMessages(journalRows, args.journalItems)
  const notices = useMemo(
    () =>
      structuredAgentSessionDeliveryNotices({
        pending,
        submissions: journalRows,
        agentName,
        startFailures,
        commandItemIds,
        journalItems: args.journalItems,
        delayedLegacyMessageIds
      }),
    [
      pending,
      journalRows,
      agentName,
      startFailures,
      commandItemIds,
      args.journalItems,
      delayedLegacyMessageIds
    ]
  )
  // A submission batch rebuilds the map; one that says the same keeps the old, so no row re-renders.
  const previousRef = useRef(notices)
  const stable = sameNoticesKept(previousRef.current, notices)
  useEffect(() => {
    previousRef.current = stable
  }, [stable])
  return stable
}

const NO_COMMANDS: ReadonlySet<string> = new Set()

function useDelayedLegacyMessages(
  submissions: readonly AgentJournalSubmission[],
  items: readonly AgentJournalRenderItem[]
): ReadonlySet<string> {
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout> | null>())
  const [elapsed, setElapsed] = useState<ReadonlySet<string>>(NO_COMMANDS)
  useEffect(() => {
    const unknown = new Set(
      submissions
        .filter((submission) => structuredAgentSessionPendingSteer(submission, items) === undefined)
        .map((submission) => submission.clientMessageId)
    )
    for (const [id, timer] of timers.current) {
      if (!unknown.has(id)) {
        if (timer !== null) {
          clearTimeout(timer)
        }
        timers.current.delete(id)
      }
    }
    for (const id of unknown) {
      if (!timers.current.has(id)) {
        timers.current.set(
          id,
          setTimeout(() => {
            timers.current.set(id, null)
            setElapsed(
              new Set([...timers.current].filter(([, timer]) => timer === null).map(([key]) => key))
            )
          }, 3_000)
        )
      }
    }
  }, [submissions, items])
  useEffect(() => {
    const current = timers.current
    return () => {
      for (const timer of current.values()) {
        if (timer !== null) {
          clearTimeout(timer)
        }
      }
      current.clear()
    }
  }, [])
  return elapsed
}

/** The loaded commands, read only while `enabled`, and held while unchanged so a streaming turn
 *  rebuilds no notice. */
function useCommandItemIds(
  items: readonly AgentJournalRenderItem[],
  enabled: boolean
): ReadonlySet<string> {
  const ids = useMemo(
    () => (enabled ? structuredAgentSessionCommandItemIds(items) : NO_COMMANDS),
    [enabled, items]
  )
  const previousRef = useRef(ids)
  const previous = previousRef.current
  const stable =
    previous.size === ids.size && [...ids].every((id) => previous.has(id)) ? previous : ids
  useEffect(() => {
    previousRef.current = stable
  }, [stable])
  return stable
}

/** `next`, reusing each notice `previous` words the same way, and `previous` itself when all are. */
function sameNoticesKept(
  previous: ReadonlyMap<string, NativeChatDeliveryNotice>,
  next: ReadonlyMap<string, NativeChatDeliveryNotice>
): ReadonlyMap<string, NativeChatDeliveryNotice> {
  if (previous === next) {
    return next
  }
  let allKept = previous.size === next.size
  const kept = new Map<string, NativeChatDeliveryNotice>()
  for (const [id, notice] of next) {
    const before = previous.get(id)
    const same =
      before !== undefined &&
      before.text === notice.text &&
      before.sending === notice.sending &&
      before.waiting === notice.waiting &&
      (before.onDismiss === undefined) === (notice.onDismiss === undefined)
    allKept &&= same
    kept.set(id, same ? before : notice)
  }
  return allKept ? previous : kept
}
