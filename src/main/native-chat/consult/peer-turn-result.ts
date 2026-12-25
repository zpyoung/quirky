// How one brief to a peer ended: its reply, or why there is none.

import type { SubmissionRejectionKind } from '../../../shared/agent-session-failure'
import type { AgentJournalSubmission } from '../../../shared/agent-session-journal-types'
import type { AgentJournalPeerCardItem } from '../../../shared/consult/consult-journal-items'
import { classifyDispatchRejection } from '../../../shared/structured-agent-session-dispatch-rejection'

export type PeerUsage = NonNullable<AgentJournalPeerCardItem['usage']>
export type PeerFailure = NonNullable<AgentJournalPeerCardItem['failure']>

export type PeerTurnResult =
  | { state: 'replied'; reply: string; usage: PeerUsage | null }
  | {
      state: 'incomplete'
      reply: string
      usage: PeerUsage | null
      failure: PeerFailure
    }
  | {
      state: 'failed'
      reply: null
      usage: PeerUsage | null
      failure: PeerFailure
    }

/** Rejections that mean the installed harness died starting, not that it can't run here. */
const START_CRASH_KINDS: ReadonlySet<SubmissionRejectionKind> = new Set<SubmissionRejectionKind>([
  'providerStartFailed',
  'startFailed',
  'restartFailed',
  'providerExited'
])

function rejectionFailureReason(submission: AgentJournalSubmission): PeerFailure['reason'] {
  const { kind } = classifyDispatchRejection(submission)
  return kind !== undefined && START_CRASH_KINDS.has(kind) ? 'crashed' : 'unavailable'
}

export function rejectedResult(submission: AgentJournalSubmission | undefined): PeerTurnResult {
  return failed(
    submission ? rejectionFailureReason(submission) : 'unavailable',
    submission?.reason ?? 'The peer could not take the brief.'
  )
}

export function failed(
  reason: PeerFailure['reason'],
  detail: string,
  extra: { usage?: PeerUsage | null; resetsAt?: number | null } = {}
): PeerTurnResult {
  return {
    state: 'failed',
    reply: null,
    usage: extra.usage ?? null,
    failure: { reason, detail, resetsAt: extra.resetsAt ?? null }
  }
}
