import type { PipelineDefinition } from '../../shared/fork-workstreams/workstream-pipeline-types'
import type {
  Workstream,
  WorkstreamCreateParams
} from '../../shared/fork-workstreams/workstream-types'
import type { IssueRecord } from '../../shared/issues/issue-types'
import type { PinnedPlan, WorkflowOrigin } from '../../shared/issues/workflows/workflow-run-types'
import type {
  FoundWork,
  LaunchIntent,
  LaunchResult,
  StartWorkLauncher
} from '../issues/workflows/workflow-launch-ports'
import {
  ResumeFailures,
  pinnedDefinitionRefusal,
  refusalOf,
  refused,
  workstreamStatus
} from './workflow-launch-outcomes'
import type { WorkstreamService } from './workstream-service'

export type WorkstreamLauncherDeps = {
  service: WorkstreamService
  /** The definition the plan pinned, read from the host's own snapshot of it. */
  pinnedDefinition(plan: PinnedPlan): PipelineDefinition
  /** The issue and intent a step key launched with, for a recovery that holds only the key. */
  recoverInputs(stepKey: string): { issue: IssueRecord; intent: LaunchIntent } | null
}

function resourceOf(record: Workstream) {
  return { kind: 'workstream' as const, workstreamId: record.id, label: record.name }
}

/** A new ordinary workstream for the issue, carrying the step key and the approved worker base. */
export function createWorkstreamLauncher(deps: WorkstreamLauncherDeps): StartWorkLauncher {
  const { service } = deps
  const failures = new ResumeFailures()

  const paramsFor = (
    plan: PinnedPlan,
    origin: WorkflowOrigin,
    issue: IssueRecord,
    intent: LaunchIntent,
    pinned: PipelineDefinition | null
  ): WorkstreamCreateParams => ({
    name: intent.title,
    tracker: {
      provider: 'quirky',
      key: issue.id,
      url: '',
      title: issue.title,
      issueKind: issue.kind
    },
    orchestratorAgent: plan.orchestratorAgent ?? '',
    ...(plan.orchestratorModel ? { orchestratorModel: plan.orchestratorModel } : {}),
    ...(pinned ? { pipelineId: pinned.id, pinnedDefinition: pinned } : {}),
    anchorRepoId: plan.repoId,
    ...(plan.repoId && plan.baseRef
      ? { workerBase: { repoId: plan.repoId, baseRef: plan.baseRef } }
      : {}),
    origin
  })

  const nameOf = (id: string): Promise<string | null> =>
    Promise.resolve().then(() => {
      try {
        return service.get(id).workstream.name
      } catch {
        return null
      }
    })

  const create = async (
    params: WorkstreamCreateParams,
    issue: IssueRecord,
    stepKey: string
  ): Promise<LaunchResult> => {
    try {
      const record = await service.create(params)
      return { status: 'started', resource: resourceOf(record) }
    } catch (error) {
      const refusal = refusalOf(error)
      const made =
        service.workflow.findByOrigin(stepKey) !== null ||
        service.workflow.provisioningFor(stepKey) !== null
      if (!refusal || made) {
        throw error
      }
      const linkedId = refusal.code === 'tracker_already_linked' ? linkedWorkstreamId(error) : null
      const linked = linkedId ? await nameOf(linkedId) : null
      return refused(
        refusal.code,
        linked ? `${issue.id} is already linked to workstream ${linked}` : refusal.reason
      )
    }
  }

  return {
    async find(stepKey): Promise<FoundWork> {
      try {
        const record = service.workflow.findByOrigin(stepKey)
        if (record) {
          const resource = resourceOf(record)
          const attempt = record.origin?.attempt ?? 1
          if (record.archivedAt !== null) {
            return { state: 'ended', resource, attempt, status: workstreamStatus(record) }
          }
          return {
            state: record.orchestrator.state === 'running' ? 'live' : 'incomplete',
            resource,
            attempt
          }
        }
        const entry = service.workflow.provisioningFor(stepKey)
        if (entry && entry.workspaceKey === null) {
          return {
            state: 'incomplete',
            attempt: entry.attempt,
            resource: { kind: 'workstream', workstreamId: entry.workstreamId, label: entry.name }
          }
        }
        return { state: 'none' }
      } catch (error) {
        return { state: 'unknown', reason: error instanceof Error ? error.message : String(error) }
      }
    },

    async launch(plan, origin, issue, intent) {
      if (!plan.orchestratorAgent) {
        return refused('orchestrator_unavailable', 'No orchestrator was chosen')
      }
      const pinned = plan.pipelineId ? pinnedDefinitionRefusal(deps.pinnedDefinition, plan) : null
      if (pinned && 'refusal' in pinned) {
        return pinned.refusal
      }
      return create(
        paramsFor(plan, origin, issue, intent, pinned?.definition ?? null),
        issue,
        origin.stepKey
      )
    },

    async resume(resource, plan, origin) {
      const pinned = plan.pipelineId ? pinnedDefinitionRefusal(deps.pinnedDefinition, plan) : null
      if (pinned && 'refusal' in pinned) {
        return pinned.refusal
      }
      const record = service.workflow.findByOrigin(origin.stepKey)
      const id = record?.id ?? (resource.kind === 'workstream' ? resource.workstreamId : '')
      try {
        let result: LaunchResult
        if (record) {
          const run = await service.workflow.resumeCreate(record.id, pinned?.definition, {
            attempt: origin.attempt,
            ...(pinned ? { pipelineId: pinned.definition.id } : {})
          })
          result = { status: 'started', resource: resourceOf(run) }
        } else {
          const recovered = deps.recoverInputs(origin.stepKey)
          if (!recovered) {
            throw new Error('The launch inputs for this step could not be found.')
          }
          result = await create(
            paramsFor(plan, origin, recovered.issue, recovered.intent, pinned?.definition ?? null),
            recovered.issue,
            origin.stepKey
          )
        }
        failures.clear(origin.stepKey)
        return result
      } catch (error) {
        if (failures.record(origin.stepKey)) {
          const abandoned = await service.workflow.abandonCreate(id)
          if (abandoned.proven) {
            failures.clear(origin.stepKey)
            return refused('launch_abandoned', "Couldn't start the workstream")
          }
        }
        throw error
      }
    },

    async status(resource) {
      if (resource.kind !== 'workstream') {
        return { state: 'gone' }
      }
      try {
        return workstreamStatus(service.get(resource.workstreamId).workstream)
      } catch {
        return { state: 'gone' }
      }
    },

    describe(resource) {
      return {
        label: resource.label,
        stop: {
          kind: 'workstream',
          id: resource.kind === 'workstream' ? resource.workstreamId : ''
        }
      }
    }
  }
}

function linkedWorkstreamId(error: unknown): string | null {
  const data = error instanceof Error ? Reflect.get(error, 'data') : null
  const id = typeof data === 'object' && data !== null ? Reflect.get(data, 'workstreamId') : null
  return typeof id === 'string' ? id : null
}
