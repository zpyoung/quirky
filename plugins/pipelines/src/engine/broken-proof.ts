import { lacksProof } from '../history/stage-completion'
import type { BrokenProof, PipelineRunRecord, StageRunState } from './run-state'

/** What failed the attempt the stage has just used up. */
export function currentBrokenProof({ brokenProof, attempts }: StageRunState): BrokenProof[] {
  return (brokenProof ?? []).filter(({ attempt }) => attempt === attempts)
}

/**
 * The last reason each earlier stage gave to fail this one, unless its proof has counted again since
 * or its workspace has left.
 */
export function unresolvedBrokenProof(
  { stages }: PipelineRunRecord,
  { brokenProof }: StageRunState
): BrokenProof[] {
  const latest = new Map(
    (brokenProof ?? []).map((proof) => [JSON.stringify([proof.stageId, proof.memberKey]), proof])
  )
  return [...latest.values()].filter(({ stageId, memberKey }) => {
    const { applicability = {} } = stages[stageId] ?? {}
    return (
      applicability[memberKey]?.applicability !== 'applies' && !lacksProof(applicability, memberKey)
    )
  })
}

export function affectedRequirements(ids: readonly string[]): string {
  return ids.length > 0 ? ` This affects ${ids.join(', ')}.` : ''
}

/** Says which earlier stage stopped passing, where, and for which requirements. */
export function brokenProofText(
  run: PipelineRunRecord,
  {
    stageId,
    memberKey,
    inputFingerprint,
    reason,
    requirements
  }: Pick<BrokenProof, 'stageId' | 'memberKey' | 'inputFingerprint' | 'reason' | 'requirements'>
): string {
  const name = run.definition.stages.find(({ id }) => id === stageId)?.name ?? stageId
  const at = inputFingerprint ? ` at ${inputFingerprint.slice(0, 8)}` : ''
  const what =
    reason === 'proof_unconfirmed'
      ? `Quirky can't confirm that ${name} still passes on ${memberKey}${at}.`
      : `${name} no longer passes on ${memberKey}${at}.`
  return `${what}${affectedRequirements(requirements)}`
}
