import { bindsMemberContent, type PipelineStage } from '../domain/pipeline-schema'
import type {
  MemberGateCheckResult,
  PipelineRunRecord,
  StageRecheck,
  StageRunState
} from '../engine/run-state'

export type StageCompletion =
  | { kind: 'verified' | 'review-unchecked' | 'approved' | 'liaison-approved' | 'accepted' }
  | { kind: 'input-changed' | 'inputs-unknown' | 'fails-now' }
  | { kind: 'skipped'; reason: string | null }

type GateResultKey = Pick<MemberGateCheckResult, 'at' | 'attempt' | 'round'>
type ResultOwner = Pick<MemberGateCheckResult, 'memberKey' | 'hostId'>
type SavedProof = Readonly<Record<string, { applicability: string; result?: number }>>
type RecheckKey = Pick<StageRecheck, 'memberKey' | 'hostId' | 'result'> & { outcome: string }

/** Only the stage's last own check counts, since any other may have read different members. */
function lastCheckResults<R extends GateResultKey>(
  gateResults: readonly R[],
  rechecks: readonly RecheckKey[] = []
): R[] {
  const repeated = new Set(
    rechecks.flatMap(({ outcome, result }) => (outcome === 'reused' ? [] : [result]))
  )
  const own = gateResults.filter((_result, index) => !repeated.has(index))
  const last = own.at(-1)
  return own.filter(
    (r) => r.at === last?.at && r.attempt === last.attempt && r.round === last.round
  )
}

/** Says nothing of this workspace but does of others: the engine drops one that has left. */
export function lacksProof(applicability: Readonly<Record<string, unknown>>, memberKey: string) {
  return Object.keys(applicability).length > 0 && !applicability[memberKey]
}

/**
 * The result each workspace stands on now: the one the engine judged last, or for a run that saved
 * none, its last repeated check or else the stage's own.
 */
export function standingCheckResults<R extends GateResultKey & ResultOwner>(state: {
  gateResults: readonly R[]
  rechecks?: readonly RecheckKey[]
  applicability?: SavedProof
  passedBy: string | null
  attempts: number
  round: number
}): R[] {
  const keyOf = ({ memberKey, hostId }: ResultOwner) => JSON.stringify([hostId, memberKey])
  const standing = new Map(
    lastCheckResults(state.gateResults, state.rechecks).map((result) => [keyOf(result), result])
  )
  const { applicability = {} } = state
  const isUnproven = ({ memberKey }: R) => lacksProof(applicability, memberKey)
  for (const { result: place } of [...(state.rechecks ?? []), ...Object.values(applicability)]) {
    const result = place === undefined ? undefined : state.gateResults[place]
    if (result && isUnproven(result)) {
      standing.delete(keyOf(result))
    } else if (result) {
      // a repeated check has its own number, but it speaks for the attempt that passed.
      const { attempts, round } = state
      standing.set(keyOf(result), { ...result, attempt: attempts + 1, round })
    }
  }
  // only a gate has proven every workspace, so an accepted stage keeps showing what failed.
  return [...standing.values()].filter((result) => state.passedBy !== 'gate' || !isUnproven(result))
}

/** A repeat can fail and be saved just before the engine says what that means for its workspace. */
function hasUnjudgedFailure({ rechecks = [], applicability = {} }: StageRunState): boolean {
  const last = new Map(rechecks.map((recheck) => [recheck.memberKey, recheck]))
  return [...last.values()].some(
    ({ memberKey, outcome, result }) =>
      outcome === 'failed' &&
      result !== applicability[memberKey]?.result &&
      !lacksProof(applicability, memberKey)
  )
}

function lastCheckVerified(state: StageRunState): boolean {
  const outcomes = lastCheckResults(state.gateResults, state.rechecks).map((r) => r.outcome)
  return outcomes.includes('verified') && outcomes.every((o) => o === 'verified' || o === 'skipped')
}

/** What the engine last said about the inputs a stage's passed check was bound to. */
export function savedProof(
  stage: Parameters<typeof bindsMemberContent>[0],
  applicability: Readonly<Record<string, { applicability: string }>> = {}
): 'applies' | 'stale' | 'unknown' {
  const proof = Object.values(applicability).map((entry) => entry.applicability)
  if (proof.includes('stale')) {
    return 'stale'
  }
  // a run saved before proof was recorded has none, and the engine can't confirm it either.
  const unrecorded = proof.length === 0 && bindsMemberContent(stage)
  return unrecorded || proof.some((said) => said !== 'applies') ? 'unknown' : 'applies'
}

function stageCompletion(stage: PipelineStage, state: StageRunState): StageCompletion | null {
  if (state.status === 'skipped') {
    return { kind: 'skipped', reason: state.skipReason }
  }
  if (state.status !== 'passed') {
    return null
  }
  const proof = savedProof(stage, state.applicability)
  if (proof === 'stale') {
    return { kind: 'input-changed' }
  }
  const said = Object.values(state.applicability ?? {})
  if (
    hasUnjudgedFailure(state) ||
    (state.rechecks && said.some(({ reasons }) => reasons.includes('status_failed')))
  ) {
    return { kind: 'fails-now' }
  }
  const answer = state.decisions.findLast(
    (d) => d.state === 'settled' && (d.optionId === 'approve' || d.optionId === 'accept')
  )
  const passedBy =
    state.passedBy ?? (answer ? (answer.optionId === 'accept' ? 'accepted' : 'approved') : null)
  if (passedBy === 'accepted') {
    return { kind: 'accepted' }
  }
  // only a hand-off card is filed after the gate passed; any other approval stood in for it.
  if (passedBy === 'approved' && answer?.kind !== 'handoff-approval') {
    return { kind: answer?.settledBy === 'liaison' ? 'liaison-approved' : 'approved' }
  }
  if (!lastCheckVerified(state)) {
    return passedBy === 'approved' ? { kind: 'approved' } : null
  }
  if (proof === 'unknown') {
    return { kind: 'inputs-unknown' }
  }
  const unchecked = state.verdicts.some(
    (v) => v.round === state.round && v.independenceUnchecked === true
  )
  return { kind: unchecked ? 'review-unchecked' : 'verified' }
}

/** Says how each stage was completed, for the panel and tools; the v1 export never carries it. */
export function withStageCompletions<S extends { stageId: string }, T extends { stages: S[] }>(
  detail: T | null,
  run: PipelineRunRecord | null
) {
  if (!detail) {
    return null
  }
  const { stages, ...rest } = detail
  return {
    ...rest,
    stages: stages.map((stage) => {
      const state = run?.stages[stage.stageId]
      const defined = run?.definition.stages.find(({ id }) => id === stage.stageId)
      return {
        ...stage,
        completion: state && defined ? stageCompletion(defined, state) : null,
        applicability: state?.applicability ?? null
      }
    })
  }
}
