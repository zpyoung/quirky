import { useCallback, useSyncExternalStore } from 'react'
import { createSubscribableScopeCache } from '@/components/native-chat/bounded-scope-cache'
import { structuredAgentSessionHostKey } from '@/runtime/structured-agent-session-host-capability'
import type { RuntimeClientTarget } from '../../../../../../shared/runtime-client-target'
import type {
  AcceptedViewReply,
  ViewInteractionState,
  ViewReply,
  ViewReplyDelivery,
  ViewReplyDraft,
  ViewReplyRefusalReason,
  ViewReplyResult,
  ViewReplyValue
} from '../../../../../../shared/view-spec/view-interaction-types'
import { viewReplyErrorFieldIds } from './view-reply-values'

// One view's unsent edits and pending answer, shared by every surface of this window that draws it.
// Held in memory only, so an unsent answer never reaches disk; the host keeps the accepted one.

/** Null when nothing proves whether the host took the answer; asking again is then safe. */
export type AnswerView = (reply: ViewReply, operationId: string) => Promise<ViewReplyResult | null>

export type ViewReplyRefusal = {
  reason: ViewReplyRefusalReason
  /** The version the refused answer was written against. */
  viewVersion: number
  message?: string
  fieldIds: readonly string[]
}

export type ViewReplyProgress = {
  /** What the person is working from. `edited` is false while they have only reached a control. */
  draft: (ViewReplyDraft & { edited: boolean; showProblems: boolean }) | null
  submission: { operationId: string; reply: ViewReply; phase: 'sending' | 'unconfirmed' } | null
  refusal: ViewReplyRefusal | null
  /** The host's answer, shown until the journal carries it. */
  accepted: { reply: AcceptedViewReply; delivery?: ViewReplyDelivery } | null
  /** Another answer was accepted while this window held one of its own. */
  notSent: boolean
}

const EMPTY: ViewReplyProgress = {
  draft: null,
  submission: null,
  refusal: null,
  accepted: null,
  notSent: false
}

const cache = createSubscribableScopeCache<ViewReplyProgress>({
  createEmptyValue: () => EMPTY,
  isEmpty: ({ draft, submission, refusal, accepted, notSent }) =>
    !draft && !submission && !refusal && !accepted && !notSent
})

/** Hosts can hold chats with the same id, so the host is part of the key. */
export function viewReplyKey(
  target: RuntimeClientTarget,
  sessionId: string,
  viewId: string
): string {
  return JSON.stringify([structuredAgentSessionHostKey(target), sessionId, viewId])
}

export const readViewReplyProgress = cache.read
export const clearViewReplyProgressForTests = cache.clearForTests

export function useViewReplyProgress(key: string | null): ViewReplyProgress {
  const subscribe = useCallback(
    (listener: () => void) => (key === null ? () => {} : cache.subscribe(key, listener)),
    [key]
  )
  return useSyncExternalStore(subscribe, () => (key === null ? EMPTY : cache.read(key)))
}

function change(key: string, next: Partial<ViewReplyProgress>): void {
  cache.write(key, { ...cache.read(key), ...next })
}

/** Marks the version the person is working from, so a later one asks them to look again. */
export function engageView(key: string, draft: ViewReplyDraft): void {
  if (cache.read(key).draft === null) {
    change(key, { draft: { ...draft, edited: false, showProblems: false } })
  }
}

/** Forgets that version once the person leaves without having entered anything. */
export function disengageView(key: string): void {
  const { draft, submission, refusal } = cache.read(key)
  if (draft && !draft.edited && !submission && !refusal) {
    change(key, { draft: null })
  }
}

/** Sets or, given undefined, clears one answer of the draft already engaged. */
export function editViewDraft(key: string, id: string, value: ViewReplyValue | undefined): void {
  const { draft, submission } = cache.read(key)
  if (!draft || submission) {
    return
  }
  const { [id]: _replaced, ...values } = draft.values
  change(key, {
    refusal: null,
    draft: {
      ...draft,
      edited: true,
      values: value === undefined ? values : { ...values, [id]: value }
    }
  })
}

export function showViewDraftProblems(key: string): void {
  const { draft } = cache.read(key)
  if (draft) {
    change(key, { draft: { ...draft, showProblems: true } })
  }
}

/** The person has looked at the newer version: `draft` is what they continue from. */
export function acceptViewRevision(key: string, draft: ViewReplyDraft, edited: boolean): void {
  change(key, { draft: { ...draft, edited, showProblems: false }, refusal: null })
}

function afterAnswer(progress: ViewReplyProgress, result: ViewReplyResult): ViewReplyProgress {
  if (result.reply) {
    const { reply, delivery } = result
    return {
      ...EMPTY,
      accepted: { reply, ...(delivery ? { delivery } : {}) },
      notSent: !result.ok
    }
  }
  return {
    ...progress,
    submission: null,
    refusal: result.ok
      ? null
      : {
          reason: result.reason,
          viewVersion: progress.submission?.reply.expectedVersion ?? 0,
          ...(result.message ? { message: result.message } : {}),
          fieldIds: viewReplyErrorFieldIds(result.errors ?? [])
        }
  }
}

async function ask(
  key: string,
  answer: AnswerView,
  submission: { operationId: string; reply: ViewReply }
): Promise<void> {
  change(key, { submission: { ...submission, phase: 'sending' }, refusal: null })
  const result = await answer(submission.reply, submission.operationId)
  const progress = cache.read(key)
  if (progress.submission?.operationId !== submission.operationId) {
    return
  }
  cache.write(
    key,
    result
      ? afterAnswer(progress, result)
      : { ...progress, submission: { ...submission, phase: 'unconfirmed' } }
  )
}

/** Submits once: a second press on any surface finds the first one's submission and does nothing. */
export function submitViewReply(
  key: string,
  answer: AnswerView,
  submission: { operationId: string; reply: ViewReply }
): void {
  const { submission: pending, accepted } = cache.read(key)
  if (!pending && !accepted) {
    void ask(key, answer, submission)
  }
}

/** Asks again about an unconfirmed answer under its own operation id, so it cannot count twice. */
export function resendViewReply(key: string, answer: AnswerView): void {
  const { submission } = cache.read(key)
  if (submission?.phase === 'unconfirmed') {
    void ask(key, answer, submission)
  }
}

/** Drops what this window held once the journal shows how the view ended. */
export function settleViewReply(key: string, standing: ViewInteractionState): void {
  const progress = cache.read(key)
  // an answer still on its way back says for itself how it ended
  if (standing.status === 'available' || progress.submission?.phase === 'sending') {
    return
  }
  const { draft, submission, refusal, accepted } = progress
  const notSent =
    standing.status === 'answered' &&
    (progress.notSent ||
      (accepted?.reply.messageId !== standing.reply.messageId &&
        (submission
          ? submission.operationId !== standing.reply.messageId
          : draft?.edited === true || refusal !== null)))
  if (draft || submission || refusal || accepted || progress.notSent !== notSent) {
    cache.write(key, { ...EMPTY, notSent })
  }
}
