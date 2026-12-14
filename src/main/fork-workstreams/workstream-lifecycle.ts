import { buildOrchestratorPreamble } from '../../shared/fork-workstreams/orchestrator-preamble'
import type { PipelineDefinition } from '../../shared/fork-workstreams/workstream-pipeline-types'
import type {
  Member,
  OneOffOutcome,
  Workstream,
  WorkstreamCreateParams
} from '../../shared/fork-workstreams/workstream-types'
import type { WorkflowOrigin } from '../../shared/issues/workflows/workflow-run-types'
import { isWorkspaceAbsenceCandidate } from '../fork-heimdall/orchestration/placement-absence'
import { describeDiscardedChanges } from './workstream-close'
import { PublicRpcError } from '../runtime/rpc/public-rpc-error'
import { workstreamError } from './workstream-escalation-port'
import { readWorkstreamDoc, type TrackerBriefDetails } from './workstream-folder'
import {
  beginProvisioning,
  createOneOffRun,
  findRecordByOrigin,
  recordOneOffEnd,
  type AttachSingleMember,
  type OneOffCreateInput,
  provisionRecord,
  rollbackCreatedWorkstream,
  type RecordCreationDeps
} from './workstream-one-off-create'
import {
  abandonCreateRecord,
  resumeCreateRecord,
  type RecoveryDeps,
  type ResumeCreateOptions
} from './workstream-workflow-recovery'
import { withdrawDecisionsInDraft } from './workstream-decision-ledger-edits'
import type { WorkstreamRecordBook } from './workstream-record-book'
import type { WorkstreamPorts } from './workstream-service-ports'
import { WorkstreamLiaisonLifecycle, notifyLiaisonState } from './workstream-liaison-lifecycle'

export type WorkstreamLifecyclePipelineHooks = {
  /** With `pinned`, that definition is validated and the library is not read. */
  validatePipelineBeforeCreate?: (pipelineId: string, pinned?: PipelineDefinition) => Promise<void>
  onPipelineApplyOnCreate?: (
    workstreamId: string,
    pipelineId: string,
    startStageId?: string | null,
    pinned?: PipelineDefinition
  ) => Promise<void>
  onWorkstreamClosed?: (workstream: Workstream) => Promise<void>
  onDecisionsWithdrawn?: (
    workstream: Workstream,
    withdrawn: readonly { decisionId: string; askId: string | null; batchId: string | null }[]
  ) => void | Promise<void>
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
  private readonly deps: RecordCreationDeps

  constructor(
    private readonly book: WorkstreamRecordBook,
    private readonly ports: WorkstreamPorts,
    private readonly attachMember?: AttachSingleMember
  ) {
    this.deps = { book, ports }
    this.liaison = new WorkstreamLiaisonLifecycle(book, ports)
  }

  create(input: WorkstreamCreateParams): Promise<Workstream> {
    return this.book.serialize(CREATE_LOCK, () => this.createLocked(input))
  }

  /** Starts a pipeline run on one existing workspace; no liaison runs, since a one-off has no one to triage for. */
  createOneOff(input: OneOffCreateInput): Promise<Workstream> {
    return this.book.serialize(CREATE_LOCK, () =>
      createOneOffRun(
        {
          ...this.deps,
          hooks: pipelineHooksByPorts.get(this.ports),
          attachMember: this.attachMember,
          launchOrchestrator: (id, mode, brief) => this.launchOrchestrator(id, mode, brief),
          resumeCreate: (id, pinned, options) =>
            resumeCreateRecord(this.recoveryDeps(), id, pinned, options)
        },
        input
      )
    )
  }

  private recoveryDeps(): RecoveryDeps {
    return {
      ...this.deps,
      hooks: pipelineHooksByPorts.get(this.ports),
      attachMember: this.attachMember,
      launchOrchestrator: (id, mode, brief) => this.launchOrchestrator(id, mode, brief),
      recoverLiaison: (id) => this.liaison.recoverMissingSeat(id)
    }
  }

  /** Finishes a half-made workflow-origin record in place; see `resumeCreateRecord`. */
  resumeCreate(
    id: string,
    pinned?: PipelineDefinition,
    options: ResumeCreateOptions = {}
  ): Promise<Workstream> {
    return resumeCreateRecord(this.recoveryDeps(), id, pinned, options)
  }

  /** Gives up on a half-made record only when all it started is proven gone. */
  abandonCreate(id: string): Promise<{ proven: boolean; remaining: string[] }> {
    return abandonCreateRecord(this.recoveryDeps(), id)
  }

  private async createLocked(input: WorkstreamCreateParams): Promise<Workstream> {
    const hooks = pipelineHooksByPorts.get(this.ports)
    const { origin, pinnedDefinition } = input
    const earlier = origin
      ? findRecordByOrigin(
          this.book.all().filter((record) => !record.oneOff),
          origin.stepKey
        )
      : null
    if (origin && earlier) {
      if (earlier.archivedAt === null) {
        return this.resumeCreate(earlier.id, pinnedDefinition, {
          attempt: origin.attempt,
          ...(input.pipelineId ? { pipelineId: input.pipelineId } : {})
        })
      }
      if ((earlier.origin?.attempt ?? 0) >= origin.attempt) {
        return structuredClone(earlier)
      }
      return this.reopenForRetry(earlier.id, origin, input)
    }
    if (input.pipelineId) {
      await hooks?.validatePipelineBeforeCreate?.(input.pipelineId, pinnedDefinition)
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

    const journaled = origin
      ? await beginProvisioning(this.deps, origin, {
          name,
          trackerKey: tracker?.key,
          workspaceKey: null,
          orchestratorAgent: input.orchestratorAgent
        })
      : undefined
    const { id, folder, homeWorkspaceId } = await provisionRecord(this.deps, {
      name,
      tracker,
      details,
      orchestratorAgent: input.orchestratorAgent,
      orchestratorModel: input.orchestratorModel ?? null,
      orchestratorLaunchOverrides: input.orchestratorLaunchOverrides,
      anchorRepoId: input.anchorRepoId ?? null,
      liaisonEnabled: true,
      oneOff: null,
      ...(origin ? { origin } : {}),
      ...(input.workerBase ? { workerBase: input.workerBase } : {}),
      ...(journaled ? { journaled } : {})
    })
    const brief = await readWorkstreamDoc(folder.folderPath, 'brief')
    if (input.pipelineId) {
      try {
        await hooks?.onPipelineApplyOnCreate?.(id, input.pipelineId, undefined, pinnedDefinition)
      } catch (error) {
        if (!origin) {
          await rollbackCreatedWorkstream(this.deps, id, folder.folderPath, homeWorkspaceId, hooks)
        }
        throw error
      }
    }
    await this.book.serialize(id, async () => {
      await this.launchOrchestrator(id, 'fresh', brief.trim())
      if (origin && this.book.require(id).orchestrator.state === 'stopped') {
        // a stopped result does not show that no session began, so recovery asks before it launches again
        throw new Error('The orchestrator did not start.')
      }
      await this.liaison.launch(id, 'fresh')
    })
    return structuredClone(this.book.require(id))
  }

  /** A Retry of an ended workstream step: reopen the record under the new attempt and apply the pinned pipeline again. */
  private async reopenForRetry(
    id: string,
    origin: WorkflowOrigin,
    input: WorkstreamCreateParams
  ): Promise<Workstream> {
    await this.reopen(id, { origin, resetPipeline: Boolean(input.pipelineId) })
    if (input.pipelineId) {
      await pipelineHooksByPorts
        .get(this.ports)
        ?.onPipelineApplyOnCreate?.(id, input.pipelineId, undefined, input.pinnedDefinition)
    }
    return structuredClone(this.book.require(id))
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
      if (oneOffOutcome === undefined && this.book.requireOwned(id).oneOff) {
        throw new PublicRpcError(
          'conflict',
          'one_off_use_stop',
          [],
          undefined,
          'This is a one-off run. Stop it with Stop run or quirky pipeline stop.'
        )
      }
      if (oneOffOutcome !== undefined) {
        const existing = this.book.requireOwned(id)
        if (existing.archivedAt !== null) {
          return structuredClone(existing)
        }
      }
      const record = this.book.requireActive(id)
      this.book.requireHistoryDrain(record)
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
          recordOneOffEnd(draft, oneOffOutcome)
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

  /**
   * Re-checks the members kept at close, then starts a fresh orchestrator on a new Run. A workflow
   * Retry passes the step's new `origin`, which is stored in the same commit, and `resetPipeline`
   * to drop the finished pipeline run so the pinned one can be applied again.
   */
  reopen(
    id: string,
    options: { origin?: WorkflowOrigin; resetPipeline?: boolean } = {}
  ): Promise<Workstream> {
    return this.book.serialize(id, async () => {
      const record = this.book.requireOwned(id)
      if (record.oneOff) {
        throw new PublicRpcError(
          'conflict',
          'one_off_not_reopenable',
          [],
          undefined,
          'A one-off run cannot be reopened. Start a new run instead.'
        )
      }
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
        if (options.origin) {
          draft.origin = options.origin
        }
        if (options.resetPipeline) {
          draft.pipelineRun = null
        }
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
