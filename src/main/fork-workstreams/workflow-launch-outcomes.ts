import type { PipelineDefinition } from '../../shared/fork-workstreams/workstream-pipeline-types'
import { validatePipelineDefinition } from '../../shared/fork-workstreams/pipeline-validation'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import type { PinnedPlan } from '../../shared/issues/workflows/workflow-run-types'
import type { LaunchResult, WorkStatus } from '../issues/workflows/workflow-launch-ports'
import { PublicRpcError } from '../runtime/rpc/public-rpc-error'
import { draftPrUrlOf } from './workstream-one-off-create'

/** How many failed recoveries of one step a launcher tolerates before it tries to give up on the create. */
export const RESUME_FAILURES_BEFORE_ABANDON = 3

/** Checks that run before a create's first effect; a failure of one of them proves nothing was made. */
const REFUSAL_REASONS: ReadonlySet<string> = new Set([
  'one_off_run_active',
  'workspace_in_other_workstream',
  'pipeline_invalid',
  'tracker_already_linked',
  'tracker_not_found',
  'workstream_name_required'
])

export function refusalOf(error: unknown): { code: string; reason: string } | null {
  return error instanceof PublicRpcError && REFUSAL_REASONS.has(error.reason)
    ? { code: error.reason, reason: error.message }
    : null
}

export function refused(code: string, reason: string): LaunchResult {
  return { status: 'refused', code, reason }
}

/**
 * The definition a plan pinned, checked before anything is created; a refusal names what is wrong
 * with it, and null means it can be applied.
 */
export function pinnedDefinitionRefusal(
  readPinned: (plan: PinnedPlan) => PipelineDefinition,
  plan: PinnedPlan
): { definition: PipelineDefinition } | { refusal: LaunchResult } {
  let definition: PipelineDefinition
  try {
    definition = readPinned(plan)
  } catch (error) {
    return {
      refusal: refused(
        'pipeline_invalid',
        error instanceof Error ? error.message : 'The pinned pipeline is not stored'
      )
    }
  }
  const issues = validatePipelineDefinition(definition)
  return issues.length > 0
    ? { refusal: refused('pipeline_invalid', `Pipeline "${definition.id}" is invalid`) }
    : { definition }
}

/** Why a person is needed, or null: a stage that waits on them, or an orchestrator that went quiet. */
export function attentionOf(record: Workstream): string | null {
  const run = record.pipelineRun
  if (!run) {
    return null
  }
  if (run.orchestratorUnresponsiveSince !== null) {
    return 'the orchestrator has not responded'
  }
  const stage = run.currentStageId ? run.stages[run.currentStageId] : undefined
  if (stage?.status === 'waiting-on-you') {
    const name = run.definition.stages.find((entry) => entry.id === run.currentStageId)?.name
    return `${name ?? run.currentStageId} is waiting on you`
  }
  return null
}

/** How a one-off run stands, from its record. */
export function oneOffStatus(record: Workstream): WorkStatus {
  if (record.archivedAt === null) {
    return { state: 'running', attention: attentionOf(record) }
  }
  switch (record.oneOff?.outcome) {
    case 'finished':
      return { state: 'done', prUrl: record.oneOff.prUrl }
    case 'worktree-removed':
      return { state: 'failed', reason: 'its worktree was removed' }
    case 'stopped':
      return { state: 'failed', reason: 'the run was stopped' }
    default:
      return { state: 'failed', reason: 'the run ended' }
  }
}

/** How an ordinary workstream stands: done when its pipeline completed, failed when archived first. */
export function workstreamStatus(record: Workstream): WorkStatus {
  if (record.pipelineRun?.status === 'completed') {
    return { state: 'done', prUrl: draftPrUrlOf(record.pipelineRun) }
  }
  if (record.archivedAt !== null) {
    return { state: 'failed', reason: 'the workstream was archived' }
  }
  return { state: 'running', attention: attentionOf(record) }
}

/** Counts failed recoveries per step key so a launcher knows when to try to give up on a create. */
export class ResumeFailures {
  private readonly counts = new Map<string, number>()

  /** Records a failure and says whether the limit is now reached. */
  record(stepKey: string): boolean {
    const next = (this.counts.get(stepKey) ?? 0) + 1
    this.counts.set(stepKey, next)
    return next >= RESUME_FAILURES_BEFORE_ABANDON
  }

  clear(stepKey: string): void {
    this.counts.delete(stepKey)
  }
}
