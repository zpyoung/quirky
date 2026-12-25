import type { RecoveryCause, RecoveryItem } from '@quirky/plugin-sdk/recovery-state'
import { currentBrokenProof } from './broken-proof'
import type {
  BrokenProof,
  PipelineRunRecord,
  StageDecisionFiling,
  StageRunState
} from './run-state'
import { openRechecks } from './stage-recheck'

type Evidence = RecoveryItem['evidence']

/** Why an open question is about earlier stages' checks, from what the accepted proof said then. */
export function earlierCheckCause(
  state: StageRunState,
  { kind, covers }: Pick<StageDecisionFiling['decision'], 'kind' | 'covers'>
): RecoveryCause | null {
  if (kind === 'rechecks-exhausted') {
    return 'rechecks_exhausted'
  }
  const broken = kind === 'attempts-exhausted' ? currentBrokenProof(state) : []
  if (broken.some(({ reason }) => reason !== 'proof_unconfirmed')) {
    return 'earlier_check_failed'
  }
  const isAskedToAccept = kind === 'stage-approval' || kind === 'handoff-approval'
  return broken.length > 0 || (isAskedToAccept && covers?.length)
    ? 'earlier_check_unconfirmed'
    : null
}

/** What failed the check a person asked for, when that was an earlier stage's proof. */
export function brokenInUnreportedCheck(state: StageRunState): BrokenProof[] {
  const { unreportedCheck, attempts } = state
  return unreportedCheck && attempts > unreportedCheck.attempts ? currentBrokenProof(state) : []
}

export function earlierCheckEvidence(
  { stages }: PipelineRunRecord,
  stageIds: readonly string[]
): Evidence {
  return [...new Set(stageIds)].map((id) => ({
    kind: 'earlier-check',
    id,
    state: stages[id]?.gateResults.length ? 'available' : 'missing'
  }))
}

export function recheckEvidence(run: PipelineRunRecord): Evidence {
  return openRechecks(run).map(({ id }) => ({ kind: 'recheck', id, state: 'available' }))
}
