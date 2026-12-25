import type { PipelineStage } from '../domain/pipeline-schema'
import type { MemberGateCheckResult, PipelineRunRecord, StageRunState } from '../engine/run-state'
import { bindsMemberContent } from '../gates/accepted-proof'

export type StageCompletion =
  | { kind: 'verified' | 'review-unchecked' | 'approved' | 'liaison-approved' | 'accepted' }
  | { kind: 'input-changed' | 'inputs-unknown' }
  | { kind: 'skipped'; reason: string | null }

type GateResultKey = Pick<MemberGateCheckResult, 'at' | 'attempt' | 'round'>

/** Only the last check counts, since an earlier one may have recorded members this one didn't need. */
export function lastCheckResults<R extends GateResultKey>(gateResults: readonly R[]): R[] {
  const last = gateResults.at(-1)
  return gateResults.filter(
    (r) => r.at === last?.at && r.attempt === last.attempt && r.round === last.round
  )
}

function lastCheckVerified(state: StageRunState): boolean {
  const outcomes = lastCheckResults(state.gateResults).map((r) => r.outcome)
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
