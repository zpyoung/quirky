import { rm } from 'node:fs/promises'
import { normalizeAutomationLaunchOverrides } from '../../shared/fork-automation-launch-settings/automation-launch-overrides-migration'
import { folderWorkspaceKey } from '../../shared/workspace-scope'
import { buildOrchestratorPreamble } from '../../shared/fork-workstreams/orchestrator-preamble'
import { workstreamBranchBase, workstreamSlug } from '../../shared/fork-workstreams/workstream-slug'
import type { WorkspaceKey } from '../../shared/folder-workspace-types'
import type { OneOffRunErrorCode } from '../../shared/fork-workstreams/one-off-run-contract'
import type { StableErrorCode } from '../../shared/public-rpc/error-contract'
import { PublicRpcError } from '../runtime/rpc/public-rpc-error'
import type { PipelineRun } from '../../shared/fork-workstreams/workstream-pipeline-types'
import type {
  Member,
  OneOffOutcome,
  OneOffRunInfo,
  OneOffStarter,
  TrackerRef,
  Workstream,
  WorkstreamActor,
  WorkstreamCreateParams
} from '../../shared/fork-workstreams/workstream-types'
import { isWorkspaceAbsenceCandidate } from '../fork-heimdall/orchestration/placement-absence'
import { describeDiscardedChanges } from './workstream-close'
import { workstreamError } from './workstream-escalation-port'
import {
  createWorkstreamFolder,
  readWorkstreamDoc,
  seedWorkstreamDocs,
  workstreamsRootForWorkspaceDir,
  type TrackerBriefDetails
} from './workstream-folder'
import { withdrawDecisionsInDraft } from './workstream-decision-ledger-edits'
import type { WorkstreamRecordBook } from './workstream-record-book'
import type { WorkstreamPorts } from './workstream-service-ports'
import { WorkstreamLiaisonLifecycle, notifyLiaisonState } from './workstream-liaison-lifecycle'
import { createWorkstreamId } from './workstream-store'

export type WorkstreamLifecyclePipelineHooks = {
  validatePipelineBeforeCreate?: (pipelineId: string) => Promise<void>
  onPipelineApplyOnCreate?: (
    workstreamId: string,
    pipelineId: string,
    startStageId?: string | null
  ) => Promise<void>
  onWorkstreamClosed?: (workstream: Workstream) => Promise<void>
  onDecisionsWithdrawn?: (
    workstream: Workstream,
    withdrawn: readonly { decisionId: string; askId: string | null; batchId: string | null }[]
  ) => void | Promise<void>
}

export type OneOffCreateInput = {
  workspaceKey: WorkspaceKey
  hostId: string
  workspaceLabel: string
  pipelineId: string
  pipelineName: string
  goal: string
  tracker: TrackerRef | null
  startStageId: string | null
  orchestratorAgent: string
  orchestratorModel: string | null
  startedBy: OneOffStarter
}

export type AttachSingleMember = (
  id: string,
  target: { hostId: string; workspaceKey: WorkspaceKey },
  actor: WorkstreamActor
) => Promise<Workstream>

const STABLE_CODE_FOR_ONE_OFF_ERROR = {
  one_off_goal_required: 'invalid_argument',
  one_off_run_active: 'conflict',
  one_off_pipeline_unavailable: 'conflict',
  one_off_orchestrator_unavailable: 'unavailable',
  not_found: 'not_found',
  not_one_off: 'invalid_argument',
  already_archived: 'conflict'
} as const satisfies Record<
  Exclude<OneOffRunErrorCode, 'workspace_in_other_workstream' | 'pipeline_not_found'>,
  StableErrorCode
>

/** A one-off refusal whose `reason` is the contract's error code and whose message is shown to the user. */
export function oneOffError(
  code: keyof typeof STABLE_CODE_FOR_ONE_OFF_ERROR,
  message: string,
  data?: Record<string, unknown>
): PublicRpcError {
  return new PublicRpcError(STABLE_CODE_FOR_ONE_OFF_ERROR[code], code, [], data, message)
}

/** The active one-off run on a workspace, if any. */
export function findActiveOneOff(
  records: readonly Workstream[],
  target: { hostId: string; workspaceKey: string }
): Workstream | undefined {
  return records.find(
    (record) =>
      record.archivedAt === null &&
      record.oneOff?.workspaceKey === target.workspaceKey &&
      record.oneOff.hostId === target.hostId
  )
}

const DRAFT_PR_URL = /\((https?:\/\/[^)\s]+)\)/

/** The draft PR URL the run's draft-pr gate recorded, or null when no such gate passed. */
function draftPrUrlOf(run: PipelineRun | undefined): string | null {
  let url: string | null = null
  for (const stage of run?.definition.stages ?? []) {
    if (stage.gate.kind !== 'evidence' || stage.gate.check !== 'draft-pr-open') {
      continue
    }
    for (const result of run?.stages[stage.id]?.gateResults ?? []) {
      const match = result.status === 'passed' ? DRAFT_PR_URL.exec(result.summary) : null
      url = match?.[1] ?? url
    }
  }
  return url
}

const pipelineHooksByPorts = new WeakMap<WorkstreamPorts, WorkstreamLifecyclePipelineHooks>()

export function registerWorkstreamLifecyclePipelineHooks(
  ports: WorkstreamPorts,
  hooks: WorkstreamLifecyclePipelineHooks
): void {
  pipelineHooksByPorts.set(ports, hooks)
}
const CREATE_LOCK = 'create'

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** The steps that start and end a workstream: create, close and reopen. */
export class WorkstreamLifecycle {
  readonly liaison: WorkstreamLiaisonLifecycle

  constructor(
    private readonly book: WorkstreamRecordBook,
    private readonly ports: WorkstreamPorts,
    private readonly attachMember?: AttachSingleMember
  ) {
    this.liaison = new WorkstreamLiaisonLifecycle(book, ports)
  }

  create(input: WorkstreamCreateParams): Promise<Workstream> {
    return this.book.serialize(CREATE_LOCK, () => this.createLocked(input))
  }

  /**
   * Starts a pipeline run on one existing workspace: the workspace is the run's only member and the
   * pipeline opens at `startStageId`. No liaison runs, since a one-off has no one to triage for.
   */
  createOneOff(input: OneOffCreateInput): Promise<Workstream> {
    return this.book.serialize(CREATE_LOCK, () => this.createOneOffLocked(input))
  }

  private async createOneOffLocked(input: OneOffCreateInput): Promise<Workstream> {
    const attachMember = this.attachMember
    if (!attachMember) {
      throw new Error('one_off_attach_unavailable')
    }
    const hooks = pipelineHooksByPorts.get(this.ports)
    const target = { hostId: input.hostId, workspaceKey: input.workspaceKey }
    const active = findActiveOneOff(this.book.all(), target)
    if (active) {
      throw oneOffError(
        'one_off_run_active',
        `${active.name} is already running on ${input.workspaceLabel}.`,
        { workstreamId: active.id }
      )
    }
    const holder = this.book.findOtherHolder(target, '')
    if (holder) {
      throw workstreamError(
        'workspace_in_other_workstream',
        `In workstream ${holder.name}. Use its pipeline instead.`,
        { workstreamId: holder.id }
      )
    }
    await hooks?.validatePipelineBeforeCreate?.(input.pipelineId)

    const tracker = input.tracker
    const trackerDetails = tracker ? await this.ports.fetchTracker(tracker) : null
    const description = [input.goal, trackerDetails?.description?.trim()]
      .filter((part): part is string => Boolean(part))
      .join('\n\n')
    const details: TrackerBriefDetails | null =
      trackerDetails || description
        ? { ...trackerDetails, ...(description ? { description } : {}) }
        : null
    const name = `${input.workspaceLabel} · ${input.pipelineName}`

    const { id, folder, homeWorkspaceId } = await this.provisionRecord({
      name,
      tracker,
      details,
      orchestratorAgent: input.orchestratorAgent,
      orchestratorModel: input.orchestratorModel,
      anchorRepoId: null,
      liaisonEnabled: false,
      oneOff: {
        workspaceKey: input.workspaceKey,
        hostId: input.hostId,
        workspaceLabel: input.workspaceLabel,
        goal: input.goal,
        startedBy: input.startedBy,
        startedAt: this.book.now().toISOString(),
        outcome: null,
        prUrl: null
      }
    })
    try {
      // stage launch resolves its member, so the member must be attached before the pipeline opens
      await attachMember(id, target, 'user')
      await hooks?.onPipelineApplyOnCreate?.(id, input.pipelineId, input.startStageId)
    } catch (error) {
      await this.rollbackCreatedWorkstream(id, folder.folderPath, homeWorkspaceId, hooks)
      throw error
    }
    const brief = await readWorkstreamDoc(folder.folderPath, 'brief')
    await this.book.serialize(id, () => this.launchOrchestrator(id, 'fresh', brief.trim()))
    return structuredClone(this.book.require(id))
  }

  private async createLocked(input: WorkstreamCreateParams): Promise<Workstream> {
    const hooks = pipelineHooksByPorts.get(this.ports)
    if (input.pipelineId) {
      await hooks?.validatePipelineBeforeCreate?.(input.pipelineId)
    }
    const tracker = input.tracker ?? null
    let details: TrackerBriefDetails | null = null
    if (tracker) {
      const key = tracker.key.trim().toLowerCase()
      const linked = this.book
        .all()
        .find(
          (record) =>
            record.archivedAt === null &&
            record.tracker?.provider === tracker.provider &&
            record.tracker.key.trim().toLowerCase() === key
        )
      if (linked) {
        throw workstreamError(
          'tracker_already_linked',
          `${tracker.key} is already linked to a workstream.`,
          { workstreamId: linked.id }
        )
      }
      details = await this.ports.fetchTracker(tracker)
      if (details === null) {
        throw workstreamError('tracker_not_found', `${tracker.key} was not found.`)
      }
    }
    const name = input.name?.trim() || (tracker ? `${tracker.key} ${tracker.title}`.trim() : '')
    if (!name) {
      throw workstreamError('workstream_name_required', 'A workstream needs a name or a ticket.')
    }

    const { id, folder, homeWorkspaceId } = await this.provisionRecord({
      name,
      tracker,
      details,
      orchestratorAgent: input.orchestratorAgent,
      orchestratorModel: input.orchestratorModel ?? null,
      orchestratorLaunchOverrides: input.orchestratorLaunchOverrides,
      anchorRepoId: input.anchorRepoId ?? null,
      liaisonEnabled: true,
      oneOff: null
    })
    const brief = await readWorkstreamDoc(folder.folderPath, 'brief')
    if (input.pipelineId) {
      try {
        await hooks?.onPipelineApplyOnCreate?.(id, input.pipelineId)
      } catch (error) {
        await this.rollbackCreatedWorkstream(id, folder.folderPath, homeWorkspaceId, hooks)
        throw error
      }
    }
    await this.book.serialize(id, async () => {
      await this.launchOrchestrator(id, 'fresh', brief.trim())
      await this.liaison.launch(id, 'fresh')
    })
    return structuredClone(this.book.require(id))
  }

  /** Creates the folder, docs, home workspace and the persisted record; undoes its own partial work on failure. */
  private async provisionRecord(args: {
    name: string
    tracker: TrackerRef | null
    details: TrackerBriefDetails | null
    orchestratorAgent: string
    orchestratorModel: string | null
    orchestratorLaunchOverrides?: WorkstreamCreateParams['orchestratorLaunchOverrides']
    anchorRepoId: string | null
    liaisonEnabled: boolean
    oneOff: OneOffRunInfo | null
  }): Promise<{
    id: string
    folder: { slug: string; folderPath: string }
    homeWorkspaceId: string
  }> {
    const { name, tracker, details } = args
    const folder = await createWorkstreamFolder({
      workspaceDir: this.ports.workspaceDir(),
      slug: workstreamSlug(name, tracker?.key),
      takenSlugs: new Set(this.book.all().map((record) => record.slug))
    })
    let homeWorkspaceId: string | null = null
    try {
      await seedWorkstreamDocs({ folderPath: folder.folderPath, name, tracker, details })
      const projectGroupId = await this.ports.ensureProjectGroup(
        workstreamsRootForWorkspaceDir(this.ports.workspaceDir())
      )
      const home = await this.ports.createFolderWorkspace({
        projectGroupId,
        name,
        folderPath: folder.folderPath
      })
      homeWorkspaceId = home.id

      const id = createWorkstreamId(this.book.now().getTime())
      const sessionId = this.ports.mintOrchestratorSessionId(args.orchestratorAgent)
      const runId = this.ports.createRun({
        objective: `Workstream ${name}`,
        coordinatorSessionId: sessionId,
        workstreamId: id
      })
      const at = this.book.now().toISOString()
      const launchOverrides = normalizeAutomationLaunchOverrides(args.orchestratorLaunchOverrides)
      const record: Workstream = {
        id,
        schemaVersion: 1,
        name,
        slug: folder.slug,
        ownerHostId: this.book.hostId,
        createdAt: at,
        updatedAt: at,
        archivedAt: null,
        tracker,
        branchBase: workstreamBranchBase(
          await this.ports.branchPrefix(folder.folderPath),
          folder.slug
        ),
        settings: { workerCap: 4, defaultWorkerAgent: null, liaisonEnabled: args.liaisonEnabled },
        home: {
          hostId: this.book.hostId,
          workspaceKey: folderWorkspaceKey(home.id),
          folderPath: folder.folderPath,
          projectGroupId
        },
        orchestrator: {
          agent: args.orchestratorAgent,
          model: launchOverrides?.model ?? args.orchestratorModel ?? null,
          ...(launchOverrides ? { launchOverrides } : {}),
          agentSessionId: sessionId,
          providerSessionId: null,
          state: 'starting',
          restarts: []
        },
        runId,
        members: [],
        todos: [],
        activity: [],
        anchorRepoId: args.anchorRepoId,
        authorshipTrackedSince: at,
        ...(args.oneOff ? { oneOff: args.oneOff } : {})
      }
      // persisted before the launch so a failed launch never loses the record
      await this.book.insert(record)
      return { id, folder, homeWorkspaceId: home.id }
    } catch (error) {
      await this.discardPartialCreate(folder.folderPath, homeWorkspaceId)
      throw error
    }
  }

  private async discardPartialCreate(
    folderPath: string,
    homeWorkspaceId: string | null
  ): Promise<void> {
    if (homeWorkspaceId) {
      await this.ports.removeFolderWorkspace(homeWorkspaceId).catch(() => undefined)
    }
    await rm(folderPath, { recursive: true, force: true }).catch(() => undefined)
  }

  private async rollbackCreatedWorkstream(
    id: string,
    folderPath: string,
    homeWorkspaceId: string | null,
    hooks: WorkstreamLifecyclePipelineHooks | undefined
  ): Promise<void> {
    let recordRemoved = false
    await this.book.serialize(id, async () => {
      const current = this.book.require(id)
      await hooks?.onWorkstreamClosed?.(current).catch(() => undefined)
      await this.ports.releaseWorkers?.(current.runId).catch(() => undefined)
      try {
        await this.book.remove(id)
        recordRemoved = true
      } catch (error) {
        console.warn('[workstreams] could not remove rolled-back workstream record', id, error)
      }
    })
    if (recordRemoved) {
      await this.discardPartialCreate(folderPath, homeWorkspaceId)
    }
  }

  /** Starts the orchestrator for the record's current session id and settles its state. The caller holds the record's lock. */
  private async launchOrchestrator(
    id: string,
    mode: 'fresh' | 'reopen',
    brief: string
  ): Promise<void> {
    const record = this.book.require(id)
    const sessionId = record.orchestrator.agentSessionId
    if (!sessionId) {
      throw new Error('workstream_orchestrator_session_missing')
    }
    const pipelineRun = record.pipelineRun
    const currentStage = pipelineRun?.currentStageId
      ? (pipelineRun.definition.stages.find((stage) => stage.id === pipelineRun.currentStageId)
          ?.name ?? pipelineRun.currentStageId)
      : null
    const preamble = buildOrchestratorPreamble({
      workstreamName: record.name,
      folderPath: record.home.folderPath,
      mode,
      workerCap: record.settings.workerCap,
      liaison: record.settings.liaisonEnabled ?? false,
      ...(pipelineRun && currentStage
        ? { pipeline: { name: pipelineRun.definition.name, currentStage } }
        : {}),
      markReadyAfterQa: record.settings.markReadyAfterQa === true
    })
    try {
      await this.ports.launchOrchestrator({
        agent: record.orchestrator.agent,
        model: record.orchestrator.model,
        ...(record.orchestrator.launchOverrides
          ? { launchOverrides: record.orchestrator.launchOverrides }
          : {}),
        homeWorkspaceKey: record.home.workspaceKey,
        sessionId,
        prompt: brief ? `${preamble}\n\n${brief}` : preamble
      })
      await this.book.commit(id, (draft) => {
        draft.orchestrator.state = 'running'
      })
    } catch (error) {
      await this.book.commit(id, (draft) => {
        draft.orchestrator.state = 'stopped'
        this.book.pushActivity(
          draft,
          'milestone',
          `The orchestrator did not start: ${errorMessage(error)}`,
          null
        )
      })
    }
  }

  /**
   * Removes the checked owned members one at a time, persisting after each so a failure part way
   * leaves an honest record, then detaches the rest, stops the orchestrator and archives. A failed
   * removal aborts the close: the workstream stays active and the user can retry.
   */
  closeCommit(
    id: string,
    removeWorkspaceKeys: readonly string[],
    options: { oneOffOutcome?: OneOffOutcome } = {}
  ): Promise<Workstream> {
    return this.book.serialize(id, async () => {
      const { oneOffOutcome } = options
      if (oneOffOutcome !== undefined) {
        const existing = this.book.requireOwned(id)
        if (existing.archivedAt !== null) {
          return structuredClone(existing)
        }
      }
      const record = this.book.requireActive(id)
      const wanted = new Set(removeWorkspaceKeys)
      const toRemove = record.members.filter((member) => wanted.has(member.workspaceKey))
      const attached = toRemove.filter((member) => member.ownership === 'attached')
      if (attached.length > 0) {
        throw workstreamError(
          'cannot_remove_attached',
          'Attached workspaces can only be detached, not removed.',
          { workspaceKeys: attached.map((member) => member.workspaceKey) }
        )
      }
      // workers in kept members keep running until every removal has succeeded
      let stoppedWorkers =
        toRemove.length > 0
          ? await this.stopLiveWorkers(
              record,
              toRemove.map((member) => member.workspaceKey)
            )
          : 0
      for (const member of toRemove) {
        await this.removeOne(record, member)
      }
      stoppedWorkers += await this.stopLiveWorkers(record)
      const current = this.book.require(id)
      const sessionId = current.orchestrator.agentSessionId
      if (sessionId) {
        await this.ports.stopOrchestrator(sessionId).catch((error: unknown) => {
          console.warn('[workstreams] orchestrator did not stop cleanly', id, error)
        })
      }
      await this.liaison.closeSession(current.liaison?.agentSessionId ?? null)
      const hooks = pipelineHooksByPorts.get(this.ports)
      await hooks?.onWorkstreamClosed?.(current).catch((error: unknown) => {
        console.warn('[workstreams] pipeline stage sessions did not stop cleanly', id, error)
      })
      const liaisonWasLive = (current.liaison?.state ?? 'stopped') !== 'stopped'
      let withdrawn: { decisionId: string; askId: string | null; batchId: string | null }[] = []
      const closed = await this.book.commit(id, (draft) => {
        for (const member of draft.members) {
          this.book.pushActivity(
            draft,
            'member-detached',
            `Detached ${member.workspaceKey}`,
            member.workspaceKey
          )
        }
        draft.orchestrator.state = 'stopped'
        if (draft.liaison) {
          draft.liaison.state = 'stopped'
        }
        if (draft.pipelineRun) {
          const closeAt = this.book.now().toISOString()
          for (const stageState of Object.values(draft.pipelineRun.stages)) {
            for (const binding of stageState.sessions) {
              if (binding.endedAt === null) {
                binding.endedAt = closeAt
              }
            }
          }
          if (draft.pipelineRun.status === 'running') {
            draft.pipelineRun.status = 'stopped'
          }
          draft.pipelineRun.updatedAt = closeAt
        }
        const archivedAt = this.book.now().toISOString()
        draft.archivedAt = archivedAt
        if (oneOffOutcome !== undefined && draft.oneOff) {
          draft.oneOff.outcome = oneOffOutcome
          draft.oneOff.prUrl = draftPrUrlOf(draft.pipelineRun)
          withdrawn = withdrawDecisionsInDraft(
            draft,
            () => true,
            'Withdrawn: the run ended',
            archivedAt
          )
        }
        this.book.pushActivity(
          draft,
          'closed',
          stoppedWorkers > 0
            ? `Workstream closed; stopped ${stoppedWorkers} live ${stoppedWorkers === 1 ? 'worker' : 'workers'}`
            : 'Workstream closed',
          null
        )
      })
      if (withdrawn.length > 0) {
        await Promise.resolve(hooks?.onDecisionsWithdrawn?.(closed, withdrawn)).catch(
          (error: unknown) => {
            console.warn('[workstreams] withdrawn decision asks did not retire cleanly', id, error)
          }
        )
      }
      if (liaisonWasLive) {
        notifyLiaisonState(id, 'stopped')
      }
      return closed
    })
  }

  /** A failed stop never blocks the close: the worktrees are removed with force either way. */
  private async stopLiveWorkers(
    record: Workstream,
    workspaceKeys?: readonly string[]
  ): Promise<number> {
    try {
      return (await this.ports.releaseWorkers?.(record.runId, workspaceKeys)) ?? 0
    } catch (error) {
      console.warn('[workstreams] live workers did not stop cleanly', record.id, error)
      return 0
    }
  }

  private async removeOne(record: Workstream, member: Member): Promise<void> {
    const evidence = await this.ports.readMemberEvidence(member).catch(() => null)
    // a retried close finds the worktree already gone when the first attempt died persisting the record
    await this.ports.removeMember(member).catch((error: unknown) => {
      if (!isWorkspaceAbsenceCandidate(error)) {
        throw error
      }
    })
    const summary = `Removed ${member.workspaceKey}${describeDiscardedChanges(evidence)}`
    await this.book.commit(record.id, (draft) => {
      draft.members = draft.members.filter((entry) => entry.workspaceKey !== member.workspaceKey)
      this.book.pushActivity(draft, 'worktree-removed', summary, member.workspaceKey)
    })
    await this.book.logLine(record, summary)
  }

  /** Re-checks the members kept at close, then starts a fresh orchestrator on a new Run. */
  reopen(id: string): Promise<Workstream> {
    return this.book.serialize(id, async () => {
      const record = this.book.requireOwned(id)
      if (record.archivedAt === null) {
        throw workstreamError('workstream_not_archived', 'This workstream is not archived.')
      }
      const kept: Member[] = []
      const dropped: Member[] = []
      const unverified: Member[] = []
      for (const member of record.members) {
        const existence = this.book.findOtherHolder(member, id)
          ? false
          : await this.ports.memberExists(member)
        if (existence === false) {
          dropped.push(member)
          continue
        }
        kept.push(member)
        if (existence === 'unverified') {
          unverified.push(member)
        }
      }
      const sessionId = this.ports.mintOrchestratorSessionId(record.orchestrator.agent)
      const runId = this.ports.createRun({
        objective: `Workstream ${record.name}`,
        coordinatorSessionId: sessionId,
        workstreamId: id
      })
      await this.book.commit(id, (draft) => {
        draft.archivedAt = null
        draft.members = kept
        draft.runId = runId
        draft.orchestrator.agentSessionId = sessionId
        draft.orchestrator.providerSessionId = null
        draft.orchestrator.state = 'starting'
        for (const member of dropped) {
          this.book.pushActivity(
            draft,
            'member-detached',
            `${member.workspaceKey} is gone and was dropped`,
            member.workspaceKey
          )
        }
        for (const member of unverified) {
          this.book.pushActivity(
            draft,
            'milestone',
            `${member.workspaceKey} could not be verified because its host is unreachable, so it was kept`,
            member.workspaceKey
          )
        }
        this.book.pushActivity(draft, 'reopened', 'Workstream reopened', null)
      })
      await this.launchOrchestrator(id, 'reopen', '')
      if (this.book.require(id).settings.liaisonEnabled === true) {
        await this.liaison.launch(id, 'reopen')
      }
      return structuredClone(this.book.require(id))
    })
  }
}
