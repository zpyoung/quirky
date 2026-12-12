import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import type { PipelineDefinition } from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import type { IssueRecord } from '../../shared/issues/issue-types'
import type {
  PinnedPlan,
  StepResource,
  WorkflowOrigin
} from '../../shared/issues/workflows/workflow-run-types'
import {
  isWorkspaceKey,
  parseWorkspaceKey,
  worktreeWorkspaceKey
} from '../../shared/workspace-scope'
import type { WorkspaceKey } from '../../shared/folder-workspace-types'
import type {
  FoundWork,
  LaunchIntent,
  LaunchResult,
  StartWorkLauncher
} from '../issues/workflows/workflow-launch-ports'
import {
  ResumeFailures,
  oneOffStatus,
  pinnedDefinitionRefusal,
  refusalOf,
  refused
} from './workflow-launch-outcomes'
import type { OneOffCreateInput } from './workstream-one-off-create'
import type { WorkstreamService } from './workstream-service'

type OneOffResource = Extract<StepResource, { kind: 'one-off' }>

/** The two things a worktree run needs from the host's worktrees; both are real git effects. */
export type WorkflowWorktreePort = {
  /** The worktree already on this branch in the repo, or null; throws when it cannot tell. */
  findByBranch(input: {
    repoId: string
    branch: string
  }): Promise<{ worktreeId: string; label: string } | null>
  create(input: {
    repoId: string
    name: string
    baseRef: string | null
    branch: string
  }): Promise<{ worktreeId: string; label: string }>
}

export type WorktreeRunLauncherDeps = {
  service: WorkstreamService
  worktrees: WorkflowWorktreePort
  /** The definition the plan pinned, read from the host's own snapshot of it. */
  pinnedDefinition(plan: PinnedPlan): PipelineDefinition
  workflowName(runId: string): string
  /** The issue and intent a step key launched with, for a recovery that holds only the key. */
  recoverInputs(stepKey: string): { issue: IssueRecord; intent: LaunchIntent } | null
}

function resourceOf(record: Workstream): OneOffResource {
  const info = record.oneOff
  if (!info) {
    throw new Error(`${record.id} is not a one-off run`)
  }
  const scope = parseWorkspaceKey(info.workspaceKey)
  return {
    kind: 'one-off',
    workstreamId: record.id,
    worktreeId: scope?.type === 'worktree' ? scope.worktreeId : null,
    workspaceKey: info.workspaceKey,
    label: record.name
  }
}

function isLive(record: Workstream): boolean {
  return (
    record.members.length > 0 &&
    record.pipelineRun !== null &&
    record.orchestrator.state === 'running'
  )
}

/**
 * A worktree run in two stages, both found again by the step: the worktree on the step's own
 * branch, then a one-off pipeline run on it that carries the step key. A git project gets a
 * worktree; a folder project runs in the folder.
 */
export function createWorktreeRunLauncher(deps: WorktreeRunLauncherDeps): StartWorkLauncher {
  const { service, worktrees } = deps
  const failures = new ResumeFailures()

  const inputFor = (
    plan: PinnedPlan,
    origin: WorkflowOrigin,
    issue: IssueRecord,
    workspace: { key: WorkspaceKey; label: string },
    pinned: PipelineDefinition
  ): OneOffCreateInput => ({
    workspaceKey: workspace.key,
    hostId: LOCAL_EXECUTION_HOST_ID,
    workspaceLabel: workspace.label,
    pipelineId: pinned.id,
    pipelineName: plan.pipelineName ?? pinned.name,
    goal: '',
    tracker: {
      provider: 'quirky',
      key: issue.id,
      url: '',
      title: issue.title,
      issueKind: issue.kind
    },
    startStageId: null,
    orchestratorAgent: plan.orchestratorAgent ?? '',
    orchestratorModel: plan.orchestratorModel,
    startedBy: {
      kind: 'workflow',
      workflowName: deps.workflowName(origin.lineage.runId),
      runId: origin.lineage.runId,
      label: `Workflow ${deps.workflowName(origin.lineage.runId)}`
    },
    origin,
    pinnedDefinition: pinned
  })

  const workspaceTaken = (key: WorkspaceKey, stepKey: string): LaunchResult | null => {
    const target = { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: key }
    const active = service.oneOff.activeFor(target)
    if (active && active.origin?.stepKey !== stepKey) {
      return refused('one_off_run_active', `${active.name} is already running there`)
    }
    const holder = service.oneOff.ordinaryHolderOf(target)
    return holder ? refused('workspace_in_other_workstream', `In workstream ${holder.name}`) : null
  }

  const createRun = async (input: OneOffCreateInput, stepKey: string): Promise<LaunchResult> => {
    try {
      const record = await service.oneOff.create(input)
      return { status: 'started', resource: resourceOf(record) }
    } catch (error) {
      const refusal = refusalOf(error)
      const made =
        service.oneOff.findByOrigin(stepKey) !== null ||
        service.oneOff.provisioningFor(stepKey) !== null
      if (refusal && !made) {
        return refused(refusal.code, refusal.reason)
      }
      throw error
    }
  }

  return {
    async find(stepKey): Promise<FoundWork> {
      try {
        const record = service.oneOff.findByOrigin(stepKey)
        if (record) {
          const resource = resourceOf(record)
          const attempt = record.origin?.attempt ?? 1
          if (record.archivedAt !== null) {
            return { state: 'ended', resource, attempt, status: oneOffStatus(record) }
          }
          return { state: isLive(record) ? 'live' : 'incomplete', resource, attempt }
        }
        const entry = service.workflow.provisioningFor(stepKey)
        const key = entry?.workspaceKey
        if (entry && key && isWorkspaceKey(key)) {
          const scope = parseWorkspaceKey(key)
          return {
            state: 'incomplete',
            attempt: entry.attempt,
            resource: {
              kind: 'one-off',
              workstreamId: entry.workstreamId,
              worktreeId: scope?.type === 'worktree' ? scope.worktreeId : null,
              workspaceKey: key,
              label: entry.name
            }
          }
        }
        return { state: 'none' }
      } catch (error) {
        return { state: 'unknown', reason: error instanceof Error ? error.message : String(error) }
      }
    },

    async launch(plan, origin, issue, intent) {
      if (!plan.orchestratorAgent || !plan.pipelineId) {
        return refused('orchestrator_unavailable', 'No orchestrator or pipeline was chosen')
      }
      const pinned = pinnedDefinitionRefusal(deps.pinnedDefinition, plan)
      if ('refusal' in pinned) {
        return pinned.refusal
      }
      if (plan.workspaceKey) {
        const taken = workspaceTaken(plan.workspaceKey, origin.stepKey)
        return (
          taken ??
          createRun(
            inputFor(
              plan,
              origin,
              issue,
              { key: plan.workspaceKey, label: issue.id },
              pinned.definition
            ),
            origin.stepKey
          )
        )
      }
      if (!plan.repoId || !intent.branchName || !intent.worktreeName) {
        return refused('repo_unavailable', 'The repo or branch for this run is missing')
      }
      const existing = await worktrees.findByBranch({
        repoId: plan.repoId,
        branch: intent.branchName
      })
      if (existing) {
        const taken = workspaceTaken(worktreeWorkspaceKey(existing.worktreeId), origin.stepKey)
        if (taken) {
          return taken
        }
      }
      const worktree =
        existing ??
        (await worktrees.create({
          repoId: plan.repoId,
          name: intent.worktreeName,
          baseRef: plan.baseRef,
          branch: intent.branchName
        }))
      return createRun(
        inputFor(
          plan,
          origin,
          issue,
          { key: worktreeWorkspaceKey(worktree.worktreeId), label: worktree.label },
          pinned.definition
        ),
        origin.stepKey
      )
    },

    async resume(resource, plan, origin) {
      const pinned = pinnedDefinitionRefusal(deps.pinnedDefinition, plan)
      if ('refusal' in pinned) {
        return pinned.refusal
      }
      const record = service.oneOff.findByOrigin(origin.stepKey)
      const id = record?.id ?? (resource.kind === 'one-off' ? resource.workstreamId : '')
      try {
        let result: LaunchResult
        if (record) {
          const run = await service.oneOff.resumeCreate(record.id, pinned.definition, {
            attempt: origin.attempt,
            pipelineId: pinned.definition.id
          })
          result = { status: 'started', resource: resourceOf(run) }
        } else {
          const recovered = deps.recoverInputs(origin.stepKey)
          if (!recovered || resource.kind !== 'one-off') {
            throw new Error('The launch inputs for this step could not be found.')
          }
          const suffix = ` · ${plan.pipelineName ?? pinned.definition.name}`
          const label = resource.label.endsWith(suffix)
            ? resource.label.slice(0, -suffix.length)
            : resource.label
          result = await createRun(
            inputFor(
              plan,
              origin,
              recovered.issue,
              { key: resource.workspaceKey, label },
              pinned.definition
            ),
            origin.stepKey
          )
        }
        failures.clear(origin.stepKey)
        return result
      } catch (error) {
        if (failures.record(origin.stepKey)) {
          const abandoned = await service.oneOff.abandonCreate(id)
          if (abandoned.proven) {
            failures.clear(origin.stepKey)
            return refused('launch_abandoned', "Couldn't start the run")
          }
        }
        throw error
      }
    },

    async status(resource) {
      if (resource.kind !== 'one-off') {
        return { state: 'gone' }
      }
      try {
        return oneOffStatus(service.get(resource.workstreamId).workstream)
      } catch {
        return { state: 'gone' }
      }
    },

    describe(resource) {
      return {
        label: resource.label,
        stop: {
          kind: 'one-off',
          id: resource.kind === 'one-off' ? resource.workstreamId : ''
        }
      }
    }
  }
}
