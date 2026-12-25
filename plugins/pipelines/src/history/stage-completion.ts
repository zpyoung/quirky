import { bindsMemberContent, type PipelineStage } from '../domain/pipeline-schema'
import type { PipelineRunRecord, StageRunState } from '../engine/run-state'

export type StageCompletion =
  | { kind: 'verified' | 'review-unchecked' | 'approved' | 'liaison-approved' | 'accepted' }
  | { kind: 'input-changed' | 'inputs-unknown' | 'fails-now' }
  | { kind: 'skipped'; reason: string | null }

/** Judges only the stage's last own check, since any other may have read different members. */
function lastCheckVerified(state: StageRunState): boolean {
  const repeated = new Set(
    state.rechecks?.flatMap(({ outcome, result }) => (outcome === 'reused' ? [] : [result]))
  )
  const own = state.gateResults.filter((_result, index) => !repeated.has(index))
  const last = own.at(-1)
  const outcomes = own
    .filter((r) => r.at === last?.at && r.attempt === last.attempt && r.round === last.round)
    .map((r) => r.outcome)
  return outcomes.includes('verified') && outcomes.every((o) => o === 'verified' || o === 'skipped')
}

function stageCompletion(stage: PipelineStage, state: StageRunState): StageCompletion | null {
  if (state.status === 'skipped') {
    return { kind: 'skipped', reason: state.skipReason }
  }
  if (state.status !== 'passed') {
    return null
  }
  const proof = Object.values(state.applicability ?? {})
  if (proof.some((entry) => entry.applicability === 'stale')) {
    return { kind: 'input-changed' }
  }
  if (state.rechecks && proof.some((entry) => entry.reasons.includes('status_failed'))) {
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
  // a run saved before proof was recorded has none, and the engine can't confirm it either.
  const unrecorded = proof.length === 0 && bindsMemberContent(stage)
  if (unrecorded || proof.some((entry) => entry.applicability !== 'applies')) {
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
