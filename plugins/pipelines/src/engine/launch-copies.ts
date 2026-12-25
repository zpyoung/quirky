import type { PipelineStage } from '../domain/pipeline-schema'
import type { PipelineRunRecord } from './run-state'
import type { StageLaunchIntent } from './stage-launch-intent'
import {
  fileLaunchDecision,
  type FiledLaunchDecision,
  type StageLaunchDeps
} from './stage-launch-preparation'
import { refusedCopyBody } from './unconfirmed-start'

export const COPIES_UNCONFIRMED =
  "Quirky couldn't confirm that every exact copy this agent would get is allowed."

/**
 * Whether a saved launch may be sent again with the exact copies in its text. A repeat can be the
 * first time that an agent gets them, so what was allowed when it was saved is not enough.
 */
export async function checkLaunchCopies(
  { handoffs }: Pick<StageLaunchDeps, 'handoffs'>,
  run: PipelineRunRecord,
  { copies = [], request: { memberKey } }: StageLaunchIntent
): Promise<'allowed' | 'refused' | 'unknown'> {
  const found = await Promise.all(
    copies.map(async (copy) => {
      const ref = { ...copy, required: true }
      const held = await handoffs.readResource?.(ref, { run, memberKey }).catch(() => null)
      if (!held || held.grant === 'unknown') {
        return 'unknown'
      }
      const { grant, audience, problem, digest } = held
      const isApproved = audience === 'worker' && problem === null && digest === copy.digest
      return grant === 'active' && isApproved ? 'allowed' : 'refused'
    })
  )
  if (found.includes('refused')) {
    return 'refused'
  }
  return found.includes('unknown') ? 'unknown' : 'allowed'
}

/** The owner is asked before the text goes, because without it nothing can look for that agent. */
export async function askAboutRefusedCopies(
  deps: Pick<StageLaunchDeps, 'runs' | 'scope' | 'nowIso'>,
  run: PipelineRunRecord,
  current: PipelineStage,
  { stageId, request }: StageLaunchIntent
): Promise<FiledLaunchDecision> {
  const asked = run.definition.stages.find(({ id }) => id === stageId) ?? current
  const body = refusedCopyBody(asked)
  const reasons = ['start_not_confirmed']
  const card = await fileLaunchDecision(deps, run, current, 'handoff-paused', body, reasons)
  deps.runs.dropLaunchText(run.projectKey, request.operationId)
  return card
}
