import { validatePipelineDefinition } from '../../shared/fork-workstreams/pipeline-validation'
import type {
  PipelineDefinition,
  PipelineLibraryEntry,
  WorkstreamPipelineApplyParams
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import { workstreamError } from './workstream-escalation-port'
import type { WorkstreamLifecyclePipelineHooks } from './workstream-lifecycle'

type PipelineCreateHooks = Pick<
  WorkstreamLifecyclePipelineHooks,
  'validatePipelineBeforeCreate' | 'onPipelineApplyOnCreate'
>

/**
 * What a create does with the pipeline it was given. With a pinned definition the live library is
 * never read, so a pipeline edited, broken or deleted after approval cannot block or change the
 * launch. A plain id is looked up and applied as before.
 */
export function createPipelineCreateHooks(deps: {
  getEntry(pipelineId: string): Promise<PipelineLibraryEntry>
  apply(
    workstreamId: string,
    params: Omit<WorkstreamPipelineApplyParams, 'id'>,
    pinnedDefinition?: PipelineDefinition
  ): Promise<unknown>
}): PipelineCreateHooks {
  return {
    validatePipelineBeforeCreate: async (pipelineId, pinned) => {
      if (pinned) {
        const issues = validatePipelineDefinition(pinned)
        if (issues.length > 0) {
          throw workstreamError('pipeline_invalid', `Pipeline "${pinned.id}" is invalid.`, {
            issues
          })
        }
        return
      }
      const entry = await deps.getEntry(pipelineId)
      if (!entry.valid || !entry.definition) {
        throw workstreamError('pipeline_invalid', `Pipeline "${pipelineId}" is invalid.`, {
          issues: entry.issues
        })
      }
    },
    onPipelineApplyOnCreate: async (workstreamId, pipelineId, startStageId, pinned) => {
      await deps.apply(
        workstreamId,
        { pipelineId, ...(startStageId ? { startStageId } : {}) },
        pinned
      )
    }
  }
}
