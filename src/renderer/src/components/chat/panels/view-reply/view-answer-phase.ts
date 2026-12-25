import type { StructuredAgentSessionHostCapabilityState } from '@/runtime/structured-agent-session-host-capability'
import type {
  AcceptedViewReply,
  ViewInteractionState,
  ViewReplyDelivery,
  ViewReplyRefusalReason
} from '../../../../../../shared/view-spec/view-interaction-types'
import type { AnswerView, ViewReplyProgress } from './view-reply-progress'

/** What the chat around a view offers it: whether its host takes answers, and how to give one. */
export type ViewReplySurface = {
  support: StructuredAgentSessionHostCapabilityState
  /** Null until this window holds the chat's session. */
  answer: AnswerView | null
  /** Where an accepted answer's message stands; undefined when the chat no longer names it. */
  delivery: (messageId: string) => ViewReplyDelivery | undefined
}

export type ViewAnswerPhase =
  /** The controls can never answer this version of the view. */
  | { kind: 'inactive'; reason: 'passive' | 'unsupported' | 'closed' | 'refused' }
  /** They cannot answer yet. */
  | { kind: 'waiting'; reason: 'checking' | 'disconnected' | 'outdated' }
  | { kind: 'open' }
  /** The view changed under the person's edits, so they look again before answering. */
  | { kind: 'review'; edited: boolean }
  | { kind: 'sending' }
  | { kind: 'unconfirmed' }
  | {
      kind: 'answered'
      reply: AcceptedViewReply
      delivery: ViewReplyDelivery | undefined
      notSent: boolean
    }

/** Refusals that no other answer to the same version could get past. */
const FINAL_REFUSALS: ReadonlySet<ViewReplyRefusalReason> = new Set([
  'unsupported',
  'not-found',
  'not-interactive',
  'spec-unavailable',
  'closed',
  'superseded'
])

function answeredPhase(
  reply: AcceptedViewReply,
  progress: ViewReplyProgress,
  surface: ViewReplySurface | undefined
): ViewAnswerPhase {
  const { accepted, notSent } = progress
  const told = accepted?.reply.messageId === reply.messageId ? accepted.delivery : undefined
  return {
    kind: 'answered',
    reply,
    delivery: surface?.delivery(reply.messageId) ?? told,
    notSent
  }
}

/** Where answering a view stands. The journal wins over what this window holds. */
export function viewAnswerPhase(
  standing: ViewInteractionState | null,
  progress: ViewReplyProgress,
  surface: ViewReplySurface | undefined
): ViewAnswerPhase {
  if (standing === null) {
    return { kind: 'inactive', reason: 'passive' }
  }
  if (standing.status === 'answered') {
    return answeredPhase(standing.reply, progress, surface)
  }
  if (standing.status === 'closed') {
    return { kind: 'inactive', reason: 'closed' }
  }
  const { version } = standing
  const { draft, submission, refusal, accepted } = progress
  // a newer row that is open again, as after a rewind, outranks an answer held from before it
  if (accepted && accepted.reply.viewVersion >= version) {
    return answeredPhase(accepted.reply, progress, surface)
  }
  if (submission) {
    return { kind: submission.phase }
  }
  if (!surface || surface.support !== 'supported') {
    return surface?.support === 'unknown'
      ? { kind: 'waiting', reason: 'checking' }
      : { kind: 'inactive', reason: 'unsupported' }
  }
  if (surface.answer === null) {
    return { kind: 'waiting', reason: 'disconnected' }
  }
  if (refusal?.viewVersion === version) {
    if (refusal.reason === 'stale-version') {
      return { kind: 'waiting', reason: 'outdated' }
    }
    if (FINAL_REFUSALS.has(refusal.reason)) {
      return { kind: 'inactive', reason: 'refused' }
    }
  }
  if (draft && draft.viewVersion !== version) {
    return { kind: 'review', edited: draft.edited }
  }
  return { kind: 'open' }
}
