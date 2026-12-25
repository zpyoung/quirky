import type {
  ResourceDerivation,
  ResourceDerivationRequest,
  ResourceSourceView
} from '@quirky/plugin-sdk'
import {
  liveRunCostSchema,
  liveRunSchema,
  liveStageSchema,
  liveVerificationSchema,
  type LiveCheck,
  type LiveRun,
  type LiveStage,
  type LiveVerification
} from './run-delivery-sources'

/** Derived by the host from `run-status`, `run-cost` and `run-verification`. Its key is a run ID. */
export const RUN_DELIVERY_TYPE = 'run-delivery'

/** `unverified` covers every stage without proof: an owner's approval, a relayed pass or a skip. */
type CheckState = 'verified' | 'failed' | 'stale' | 'unverified' | 'unknown'
/** `unknown` means that something needed to decide was missing, stale or withheld. */
type Delivery = 'running' | 'stopped' | 'verified' | 'unverified' | 'unknown'

/** Statuses in which a stage's last evaluation is still about what the stage holds. */
const SETTLED_STATUSES = ['passed', 'waiting-on-you', 'checking-gate']

function recordsOf(source: ResourceSourceView | undefined, isWanted: (id: string) => boolean) {
  return source && 'records' in source
    ? source.records.flatMap(({ id, value }) => (isWanted(id) ? [value] : []))
    : []
}
const isStage = (id: string) => id.startsWith('stage.')

/** What each member's last known commit is, by when a check of the result ran on it. */
function newestDigests(stages: readonly LiveVerification[]): ReadonlyMap<string, string> {
  const checks = stages
    .filter(({ testsBaseline }) => !testsBaseline)
    .flatMap((stage) => stage.checks)
    .toSorted((a, b) => Date.parse(a.at) - Date.parse(b.at))
  return new Map(
    checks.flatMap((check) => (check.digest === null ? [] : [[memberOf(check), check.digest]]))
  )
}

/** Only a check says which commit it saw, so nothing covers what an agent did after the last one. */
function endsUntested(run: LiveRun | undefined, stages: readonly LiveVerification[]): boolean {
  const lastTested = Math.max(
    -1,
    ...stages.flatMap(({ testsBaseline, checks, ordinal }) =>
      !testsBaseline && checks.some(({ digest }) => digest !== null) ? [ordinal] : []
    )
  )
  return (
    run?.status === 'completed' &&
    stages.some(({ hasNewerWork, ordinal }) => hasNewerWork && ordinal >= lastTested)
  )
}

const memberOf = ({ memberId, hostId }: LiveCheck) => JSON.stringify([hostId, memberId])

/** What the run says now, which decides whether an old pass still counts. */
type Standing = {
  isProofCurrent: boolean
  isUntested: boolean
  stage: LiveStage | undefined
  newest: ReadonlyMap<string, string>
}

/** A pass counts only for the attempt, round and commit that the run holds now. */
function checkState(
  check: LiveCheck,
  { testsBaseline }: LiveVerification,
  { isProofCurrent, isUntested, stage, newest }: Standing
): CheckState {
  if (!stage) {
    return 'unknown'
  }
  if (check.outcome !== 'verified') {
    return check.outcome === 'skipped' ? 'unverified' : check.outcome
  }
  const isCurrent =
    isProofCurrent &&
    !isUntested &&
    SETTLED_STATUSES.includes(stage.status) &&
    check.attempt === stage.attempts + 1 &&
    check.round === stage.round &&
    (testsBaseline || newest.get(memberOf(check)) === check.digest)
  return isCurrent ? 'verified' : 'stale'
}

function worstOf(states: readonly CheckState[]): CheckState {
  const order: CheckState[] = ['unknown', 'failed', 'stale', 'unverified', 'verified']
  return order.find((state) => states.includes(state)) ?? 'unverified'
}

function stageVerification(verification: LiveVerification, standing: Standing) {
  const { check, passedBy } = verification
  const checks = verification.checks.map((item) => {
    const { memberId, hostId, attempt, round, digest, at } = item
    const state = checkState(item, verification, standing)
    return { memberId, hostId, state, attempt, round, digest, at }
  })
  const hasPass = verification.checks.some(({ outcome }) => outcome === 'verified')
  // A gate passes when some workspaces are proven and the rest held nothing to check.
  const needed = verification.checks.filter(({ outcome }) => !hasPass || outcome !== 'skipped')
  return {
    /** Null when no check is asked for, which is not the same as a passed one. */
    state:
      check === null
        ? null
        : worstOf(needed.map((item) => checkState(item, verification, standing))),
    check,
    passedBy,
    checks
  }
}

type RequiredChecks = readonly { state: CheckState | null }[]

function statesOf(required: RequiredChecks): CheckState[] {
  return required.map(({ state }) => state ?? 'unverified')
}

function deliveryOf(status: LiveRun['status'] | null, required: RequiredChecks | null): Delivery {
  if (status === 'running' || status === 'stopped') {
    return status
  }
  if (status === null || required === null) {
    return 'unknown'
  }
  const state = worstOf(statesOf(required))
  return state === 'unknown' || state === 'verified' ? state : 'unverified'
}

/**
 * One summary of how far a run came, what proves it and what it cost, from the sources this reader
 * may see. It reads nothing itself, and no gap in a source ever turns into a result.
 */
export function deriveRunDelivery({ key, sources }: ResourceDerivationRequest): ResourceDerivation {
  const { run: runSource, cost: costSource, verification: verificationSource } = sources
  const run = recordsOf(runSource, (id) => id === 'run').map((value) =>
    liveRunSchema.parse(value)
  )[0]
  const stages = recordsOf(runSource, isStage).map((value) => liveStageSchema.parse(value))
  const cost = recordsOf(costSource, () => true).map((value) => liveRunCostSchema.parse(value))[0]
  const verifications = recordsOf(verificationSource, isStage).map((value) =>
    liveVerificationSchema.parse(value)
  )
  const newest = newestDigests(verifications)
  const isUntested = endsUntested(run, verifications)
  const stageOf = new Map(stages.map((stage) => [stage.stageId, stage]))
  const isRunCurrent = runSource?.state === 'current'
  const revisionOf = (source: ResourceSourceView | undefined) =>
    source && 'revision' in source ? source.revision : null
  const proven = new Set(verifications.map(({ stageId }) => stageId))
  const isProofCurrent =
    isRunCurrent &&
    verificationSource?.state === 'current' &&
    verificationSource.coverage.state === 'complete' &&
    // Both count the same commits, so a check is never judged against another state of the run.
    revisionOf(verificationSource) === revisionOf(runSource) &&
    stages.every(({ stageId }) => proven.has(stageId))
  const verified = new Map(
    verifications.map((item) => {
      const stage = stageOf.get(item.stageId)
      return [item.stageId, stageVerification(item, { isProofCurrent, isUntested, stage, newest })]
    })
  )
  const costOf = new Map(cost?.stages.map((stage) => [stage.stageId, stage.cost]))
  const required = [...verified.values()].filter(({ check }) => check !== null)

  const listed = new Map(
    [...verifications, ...stages].map(({ stageId, ordinal }) => [stageId, ordinal])
  )
  const records = [...listed].map(([stageId, ordinal]) => {
    const stage = stageOf.get(stageId)
    return {
      id: `stage.${ordinal}`,
      value: {
        stageId,
        ordinal,
        ...(stage && {
          name: stage.name,
          status: stage.status,
          attempt: stage.attempts + 1,
          round: stage.round,
          pendingDecision: stage.pendingDecision
        }),
        ...(verified.has(stageId) && { verification: verified.get(stageId) }),
        ...(costOf.has(stageId) && { cost: costOf.get(stageId) })
      }
    }
  })
  const done = stages.filter(({ status }) => status === 'passed' || status === 'skipped').length
  const summary = {
    runId: key,
    delivery: deliveryOf(isRunCurrent && run ? run.status : null, isProofCurrent ? required : null),
    ...(run && {
      status: run.status,
      currentStageId: run.currentStageId,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      progress: { done, total: stages.length }
    }),
    ...(verificationSource &&
      'records' in verificationSource && {
        verification: {
          state:
            required.length > 0 ? worstOf(statesOf(required)) : isProofCurrent ? null : 'unknown',
          verified: required.filter(({ state }) => state === 'verified').length,
          required: required.length
        }
      }),
    // The provider's own total. Adding the stages up again would count late corrections twice.
    ...(cost && { cost: cost.cost }),
    sources: Object.entries(sources).map(([id, source]) => ({
      id,
      state: source.state,
      revision: revisionOf(source)
    }))
  }
  const isCostKnown = !cost || (cost.cost.micros !== null && cost.cost.quality !== 'partial')
  return {
    records: [{ id: 'summary', value: summary }, ...records],
    missing: isCostKnown ? [] : ['cost.micros']
  }
}
