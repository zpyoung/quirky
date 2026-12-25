import type { PipelineStage } from '../domain/pipeline-schema'
import type { PipelineRunRecord, StageRunState } from '../engine/run-state'
import { bindsMemberContent } from '../gates/accepted-proof'

export type StageCompletion =
  | { kind: 'verified' | 'review-unchecked' | 'approved' | 'liaison-approved' | 'accepted' }
  | { kind: 'input-changed' | 'inputs-unknown' }
  | { kind: 'skipped'; reason: string | null }

/** Judges only the last check, since an earlier one may have recorded members this one didn't need. */
function lastCheckVerified(state: StageRunState): boolean {
  const last = state.gateResults.at(-1)
  const outcomes = state.gateResults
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
