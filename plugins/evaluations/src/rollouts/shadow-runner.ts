import { bindOwnUsage } from '../experiments/trial-budget'
import { CALL_WINDOW_MS, isDue } from '../experiments/experiment-run'
import { isSameActor, type Actor, type DecisionReason } from '../evidence/evidence-records'
import type { EvaluationRecords, Send, StateKey } from '../records/evaluation-records'
import { grantProblems } from './approval-checks'
import { deploymentUsage, NO_TRIAL_SPEND, usageProblems } from './deployment-budget'
import { changeDeployment, refuse, type DeploymentDraft, type Result } from './deployment-change'
import { isAuthor } from './deployment-record'
import type { DeploymentState } from './deployment-state'
import { answerOrNull, retryAfter, type Clock } from './outside-calls'
import { spend, type ShadowLedger } from './shadow-ledger'
import {
  admitShadowReview,
  agreementOf,
  summarizeShadow,
  type ReviewSide,
  type ShadowInput,
  type ShadowReview,
  type ShadowSummary
} from './shadow-review'
import {
  launchReplySchema,
  progressSchema,
  shadowLimitsSchema,
  shadowResultSchema,
  shadowSendSchema,
  stopReplySchema,
  type ShadowLimits,
  type ShadowProgress,
  type ShadowResult,
  type ShadowReviewer,
  type ShadowSend
} from './shadow-reviewer'
import { readDeployment } from './stored-deployment'

const SHADOW_SEND = 'shadow-review'
const SEND_LIFETIME_MS = 300_000
const POLL_MS = 15_000
/** How long after its time limit a review may go without an end, a result or its whole cost. */
const ENDED_WAIT_MS = 86_400_000
const LOOKS_BEFORE_GIVING_UP = 3
const CURRENCY = 'USD'
const NOT_FINISHED = 'not_finished'

type Offer = { review: ShadowInput; live: ReviewSide; limits: ShadowLimits }

const isUnfinished = ({ candidate }: ShadowReview): boolean =>
  candidate.status === 'incomplete' && candidate.reason === NOT_FINISHED

const shadowGrantProblems = (state: DeploymentState, now: number): DecisionReason[] =>
  grantProblems({ ...state, phase: 'shadow', notBefore: null, now })

function withReview(
  ledger: ShadowLedger,
  reviewId: string,
  change: Partial<ShadowReview>
): ShadowLedger {
  return {
    ...ledger,
    reviews: ledger.reviews.map((review) =>
      review.reviewId === reviewId ? { ...review, ...change } : review
    )
  }
}

/**
 * Holds the money of one shadow review and stores its request, without sending it, so the live run
 * never waits. The live result stays here. One input gets one review, however often it is offered.
 */
export function offerShadowReview(
  records: EvaluationRecords,
  reviewer: Pick<ShadowReviewer, 'enforcesLimits'>,
  key: StateKey,
  { review, live, limits }: Offer,
  now: number
): Result {
  const { success } = shadowLimitsSchema.safeParse(limits)
  if (!success || !reviewer.enforcesLimits) {
    return refuse(success ? 'bounds_not_enforced' : 'limits_malformed', review.inputDigest)
  }
  return changeDeployment(records, key, now, (draft): Result => {
    const { deployment, phase } = draft.lifecycle
    const { budget, reviews } = draft.shadow
    const admission = admitShadowReview({
      deployment,
      phase,
      review,
      budget,
      problems: [
        ...usageProblems(deployment, deploymentUsage(budget, deployment, NO_TRIAL_SPEND), false),
        ...shadowGrantProblems(draft.lifecycle, now)
      ],
      bound: { bound: limits, boundKind: { costMicros: 'enforced', activeMs: 'enforced' } },
      now
    })
    if (admission.kind === 'skipped' || review.snapshotDigest === null) {
      return admission.kind === 'skipped'
        ? { ok: false, reasons: admission.reasons }
        : refuse('snapshot_missing')
    }
    const { operationId } = admission
    const request: ShadowSend = {
      operationId: `evaluations:${operationId}`,
      configuration: deployment.candidate.configuration,
      inputDigest: review.inputDigest,
      snapshotDigest: review.snapshotDigest,
      limits,
      expiresAt: now + SEND_LIFETIME_MS
    }
    const entry: ShadowReview = {
      version: 1,
      reviewId: operationId,
      deploymentId: deployment.id,
      inputDigest: review.inputDigest,
      isIsolated: false,
      live,
      candidate: { status: 'incomplete', reason: NOT_FINISHED },
      adjudication: null
    }
    draft.shadow = spend({ budget: admission.budget, reviews: [...reviews, entry] }, [
      { type: 'dispatch', opId: operationId, now }
    ])
    records.addSend({
      key,
      operationId: request.operationId,
      kind: SHADOW_SEND,
      subjectId: operationId,
      request,
      at: now,
      dueAt: now
    })
    return { ok: true, reasons: [] }
  })
}

type OpenReview = { send: Send; isWanted: boolean }

/** Null when the row is closed already. */
function changeReview<T>(
  records: EvaluationRecords,
  key: StateKey,
  operationId: string,
  now: number,
  change: (draft: DeploymentDraft, open: OpenReview) => T
): T | null {
  return changeDeployment(records, key, now, (draft) => {
    const send = records.sends(key).find((row) => row.operationId === operationId)
    return !send || send.status === 'closed'
      ? null
      : change(draft, {
          send,
          isWanted:
            draft.lifecycle.phase === 'shadow' &&
            shadowGrantProblems(draft.lifecycle, now).length === 0
        })
  })
}

/** Nothing ran under this ID, and nothing will. */
function closeUnsent(
  records: EvaluationRecords,
  draft: DeploymentDraft,
  { key, operationId, subjectId, status }: Send
): void {
  draft.shadow = withReview(
    spend(draft.shadow, [{ type: 'release', opId: subjectId, proof: 'not-sent' }]),
    subjectId,
    { candidate: { status: 'incomplete', reason: 'not_started' } }
  )
  records.moveSend(key.projectKey, operationId, status, { status: 'closed' })
}

async function launchOrLookUp(
  records: EvaluationRecords,
  reviewer: ShadowReviewer,
  { send, isWanted }: OpenReview,
  clock: Clock
): Promise<void> {
  const { key, operationId } = send
  const request = shadowSendSchema.parse(send.request)
  const isFirst = send.failures === 0
  const found = isFirst
    ? ({ status: 'missing' } as const)
    : await answerOrNull(launchReplySchema, () => reviewer.find(operationId))
  // an expired request makes the reviewer say what did start, or refuse this ID for good
  const maySend = isFirst || isWanted || clock.now() > request.expiresAt
  const reply =
    found?.status === 'missing' && maySend
      ? await answerOrNull(launchReplySchema, () => reviewer.start(request))
      : found
  const now = clock.now()
  changeReview(records, key, operationId, now, (draft, open) => {
    if (open.send.status !== 'unknown') {
      return
    }
    if (reply?.status === 'not-started' && !reply.isUnavailable) {
      closeUnsent(records, draft, open.send)
      return
    }
    records.moveSend(
      key.projectKey,
      operationId,
      'unknown',
      reply?.status === 'started'
        ? {
            status: open.isWanted ? 'running' : 'stopping',
            reference: reply.reference,
            failures: 0,
            dueAt: open.isWanted ? now + POLL_MS : now
          }
        : {
            status: 'unknown',
            dueAt: now + Math.max(CALL_WINDOW_MS, retryAfter(open.send.failures))
          }
    )
  })
}

type Ended = Extract<ShadowProgress, { status: 'ended' }>

const knownMicros = ({ cost }: Ended): number | null =>
  cost?.currency === CURRENCY ? cost.micros : null

/** Until then the cost may still change, so the whole bound stays held. */
const isCostSettled = (progress: Ended): boolean =>
  progress.isFinal || (progress.quality === 'reported' && knownMicros(progress) !== null)

function charge(ledger: ShadowLedger, opId: string, progress: Ended): ShadowLedger {
  const { quality, activeMs } = progress
  const cumulativeMicros = knownMicros(progress)
  return spend(ledger, [
    bindOwnUsage(opId),
    { type: 'observe', sourceKey: opId, opId, cumulativeMicros, quality, final: true },
    {
      type: 'finish',
      opId,
      quality: cumulativeMicros === null ? 'unavailable' : quality,
      activeMs
    }
  ])
}

/** Money of a review whose end or cost never becomes known stays held for good. */
function recordProgress(
  records: EvaluationRecords,
  draft: DeploymentDraft,
  { send, isWanted }: OpenReview,
  progress: ShadowProgress | null,
  result: ShadowResult | null,
  now: number
): void {
  const { key, operationId, subjectId, failures, createdAt, status } = send
  const { limits } = shadowSendSchema.parse(send.request)
  const hasEnded = progress?.status === 'ended'
  const isMeasured = () => draft.shadow.budget.operations[subjectId].state === 'settled'
  if (hasEnded && !isMeasured() && isCostSettled(progress)) {
    draft.shadow = charge(draft.shadow, subjectId, progress)
  }
  const isPending = draft.shadow.reviews.some(
    (review) => review.reviewId === subjectId && isUnfinished(review)
  )
  if (result && isPending) {
    draft.shadow = withReview(draft.shadow, subjectId, result)
  }
  const isGivenUp =
    failures >= LOOKS_BEFORE_GIVING_UP && now >= createdAt + limits.activeMs + ENDED_WAIT_MS
  const isComplete =
    hasEnded && (isMeasured() || progress.isFinal) && (!isWanted || !isPending || result !== null)
  if (progress?.status !== 'running' && (isComplete || isGivenUp)) {
    if (!isMeasured() && !(hasEnded && progress.isFinal)) {
      draft.shadow = spend(draft.shadow, [
        { type: 'finish', opId: subjectId, quality: 'unavailable', activeMs: null }
      ])
    }
    if (isPending && result === null) {
      const candidate = { status: 'incomplete', reason: 'no_result' } as const
      draft.shadow = withReview(draft.shadow, subjectId, { candidate })
    }
    records.moveSend(key.projectKey, operationId, status, { status: 'closed' })
    return
  }
  const isWorking = progress?.status === 'running' && isWanted
  records.moveSend(key.projectKey, operationId, status, {
    status: isWanted ? 'running' : 'stopping',
    failures: isWorking ? 0 : failures,
    dueAt: now + (isWorking ? POLL_MS : retryAfter(failures))
  })
}

async function followReview(
  records: EvaluationRecords,
  reviewer: ShadowReviewer,
  { send: { key, operationId }, isWanted }: OpenReview,
  reference: string,
  clock: Clock
): Promise<void> {
  const observe = () => answerOrNull(progressSchema, () => reviewer.observe(reference))
  let progress = await observe()
  if (!isWanted && progress?.status !== 'ended') {
    const stopped = await answerOrNull(stopReplySchema, () => reviewer.stop(operationId, reference))
    progress = stopped?.ended ? await observe() : progress
  }
  const result =
    progress?.status === 'ended'
      ? await answerOrNull(shadowResultSchema, () => reviewer.result(reference))
      : null
  const now = clock.now()
  changeReview(records, key, operationId, now, (draft, open) =>
    recordProgress(records, draft, open, progress, result, now)
  )
}

/** Holds the row for the time of the calls. Null when it isn't due, or was never sent and no longer wanted. */
function claimReview(
  records: EvaluationRecords,
  key: StateKey,
  operationId: string,
  now: number
): OpenReview | null {
  return changeReview(records, key, operationId, now, (draft, open) => {
    const { send, isWanted } = open
    if (!isDue(send, now)) {
      return null
    }
    if (send.reference === null && send.failures === 0 && !isWanted) {
      closeUnsent(records, draft, send)
      return null
    }
    records.moveSend(key.projectKey, operationId, send.status, {
      status: send.status,
      dueAt: now + CALL_WINDOW_MS,
      failures: send.failures + 1
    })
    return open
  })
}

/** One step for every review that is due. Once the shadow phase is over it stops what still runs. */
export async function advanceShadowReviews(
  records: EvaluationRecords,
  reviewer: ShadowReviewer,
  key: StateKey,
  clock: Clock
): Promise<void> {
  const open = records
    .sends(key)
    .filter(({ kind, status }) => kind === SHADOW_SEND && status !== 'closed')
  for (const { operationId } of open) {
    const claimed = claimReview(records, key, operationId, clock.now())
    if (claimed) {
      const { reference } = claimed.send
      await (reference === null
        ? launchOrLookUp(records, reviewer, claimed, clock)
        : followReview(records, reviewer, claimed, reference, clock))
    }
  }
}

type Adjudication = Pick<NonNullable<ShadowReview['adjudication']>, 'favours' | 'evidenceIds'> & {
  reviewId: string
}

/** Says who was right about a disagreement, once. It changes no gate and no live run. */
export function adjudicateShadowReview(
  records: EvaluationRecords,
  key: StateKey,
  { reviewId, favours, evidenceIds }: Adjudication,
  actor: Actor,
  now: number
): Result {
  return changeDeployment(records, key, now, (draft): Result => {
    const review = draft.shadow.reviews.find((entry) => entry.reviewId === reviewId)
    if (!review) {
      return refuse('review_unknown', reviewId)
    }
    if (isAuthor(draft.lifecycle.deployment, actor)) {
      return refuse('adjudicator_is_author', actor.id)
    }
    if (evidenceIds.length === 0) {
      return refuse('evidence_missing', reviewId)
    }
    if (['agree', 'incomplete'].includes(agreementOf(review))) {
      return refuse('nothing_to_settle', reviewId)
    }
    if (review.adjudication) {
      const { favours: earlier, actor: judge } = review.adjudication
      return earlier === favours && isSameActor(judge, actor)
        ? { ok: true, replayed: true, reasons: [] }
        : refuse('already_adjudicated', reviewId)
    }
    draft.shadow = withReview(draft.shadow, reviewId, {
      adjudication: { favours, evidenceIds, actor, at: now }
    })
    return { ok: true, reasons: [] }
  })
}

export function shadowSummary(records: EvaluationRecords, key: StateKey): ShadowSummary {
  const { lifecycle, shadow } = readDeployment(records, key)
  return summarizeShadow({ deployment: lifecycle.deployment, ...shadow })
}
