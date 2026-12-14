import { rm } from 'node:fs/promises'
import { normalizeAutomationLaunchOverrides } from '../../shared/fork-automation-launch-settings/automation-launch-overrides-migration'
import { buildOrchestratorPreamble } from '../../shared/fork-workstreams/orchestrator-preamble'
import { workstreamBranchBase, workstreamSlug } from '../../shared/fork-workstreams/workstream-slug'
import type {
  Member,
  TrackerRef,
  Workstream,
  WorkstreamCreateParams
} from '../../shared/fork-workstreams/workstream-types'
import type { WorkflowOrigin } from '../../shared/issues/workflows/workflow-run-types'
import { folderWorkspaceKey } from '../../shared/workspace-scope'
import { isWorkspaceAbsenceCandidate } from '../fork-heimdall/orchestration/placement-absence'
import { describeDiscardedChanges } from './workstream-close'
import { workstreamError } from './workstream-escalation-port'
import {
  createWorkstreamFolder,
  ensureWorkstreamFolder,
  planWorkstreamFolder,
  readWorkstreamDoc,
  seedWorkstreamDocs,
  workstreamsRootForWorkspaceDir,
  type TrackerBriefDetails
} from './workstream-folder'
import type { ProvisioningEntry } from './workstream-provisioning-journal'
import { createWorkstreamId } from './workstream-store'
import {
  abandonCreateRecord,
  resumeCreateRecord,
  type RecoveryDeps,
  type ResumeCreateOptions
} from './workstream-workflow-recovery'
import type { WorkstreamRecordBook } from './workstream-record-book'
import type { WorkstreamPorts } from './workstream-service-ports'
import { WorkstreamLiaisonLifecycle, notifyLiaisonState } from './workstream-liaison-lifecycle'

type RecordCreationDeps = { book: WorkstreamRecordBook; ports: WorkstreamPorts }

type ProvisionRecordArgs = {
  name: string
  tracker: TrackerRef | null
  details: TrackerBriefDetails | null
  orchestratorAgent: string
  orchestratorModel: string | null
  orchestratorLaunchOverrides?: WorkstreamCreateParams['orchestratorLaunchOverrides']
  origin?: WorkflowOrigin
  workerBase?: Workstream['workerBase']
  journaled?: ProvisioningEntry
}

/** The record with the highest attempt for a workflow step key, archived ones included. */
export function findRecordByOrigin(
  records: readonly Workstream[],
  stepKey: string
): Workstream | null {
  let best: Workstream | null = null
  for (const record of records) {
    if (record.origin?.stepKey !== stepKey) {
      continue
    }
    const better =
      best === null ||
      record.origin.attempt > (best.origin?.attempt ?? 0) ||
      (record.origin.attempt === (best.origin?.attempt ?? 0) && record.createdAt > best.createdAt)
    if (better) {
      best = record
    }
  }
  return best
}

async function beginProvisioning(
  { book, ports }: RecordCreationDeps,
  origin: WorkflowOrigin,
  subject: {
    name: string
    trackerKey: string | undefined
    orchestratorAgent: string
  }
): Promise<ProvisioningEntry> {
  const existing = book.journal.find(origin.stepKey)
  if (existing) {
    return existing
  }
  const taken = new Set([
    ...book.all().map((record) => record.slug),
    ...book.journal.list().map((entry) => entry.slug)
  ])
  const folder = await planWorkstreamFolder({
    workspaceDir: ports.workspaceDir(),
    slug: workstreamSlug(subject.name, subject.trackerKey),
    takenSlugs: taken
  })
  const entry: ProvisioningEntry = {
    stepKey: origin.stepKey,
    attempt: origin.attempt,
    workstreamId: createWorkstreamId(book.now().getTime()),
    slug: folder.slug,
    folderPath: folder.folderPath,
    orchestratorSessionId: ports.mintOrchestratorSessionId(subject.orchestratorAgent),
    createdAt: book.now().toISOString(),
    name: subject.name,
    workspaceKey: null
  }
  await book.journal.begin(entry)
  return entry
}

async function discardPartialCreate(
  ports: WorkstreamPorts,
  folderPath: string,
  homeWorkspaceId: string | null
): Promise<void> {
  if (homeWorkspaceId) {
    await ports.removeFolderWorkspace(homeWorkspaceId).catch(() => undefined)
  }
  await rm(folderPath, { recursive: true, force: true }).catch(() => undefined)
}

async function provisionRecord(
  { book, ports }: RecordCreationDeps,
  args: ProvisionRecordArgs
): Promise<{ id: string; folder: { slug: string; folderPath: string } }> {
  const { name, tracker, details, journaled } = args
  let folder: { slug: string; folderPath: string }
  if (journaled) {
    await ensureWorkstreamFolder(journaled.folderPath)
    folder = { slug: journaled.slug, folderPath: journaled.folderPath }
  } else {
    folder = await createWorkstreamFolder({
      workspaceDir: ports.workspaceDir(),
      slug: workstreamSlug(name, tracker?.key),
      takenSlugs: new Set(book.all().map((record) => record.slug))
    })
  }
  let homeWorkspaceId: string | null = null
  try {
    await seedWorkstreamDocs({ folderPath: folder.folderPath, name, tracker, details })
    const projectGroupId = await ports.ensureProjectGroup(
      workstreamsRootForWorkspaceDir(ports.workspaceDir())
    )
    const found = journaled ? await ports.findFolderWorkspaceByPath?.(folder.folderPath) : null
    const home =
      found ??
      (await ports.createFolderWorkspace({
        projectGroupId,
        name,
        folderPath: folder.folderPath
      }))
    homeWorkspaceId = home.id

    const id = journaled?.workstreamId ?? createWorkstreamId(book.now().getTime())
    const sessionId =
      journaled?.orchestratorSessionId ?? ports.mintOrchestratorSessionId(args.orchestratorAgent)
    const runId =
      (journaled ? ports.findRunByWorkstreamId?.(id) : null) ??
      ports.createRun({
        objective: `Workstream ${name}`,
        coordinatorSessionId: sessionId,
        workstreamId: id
      })
    const at = book.now().toISOString()
    const launchOverrides = normalizeAutomationLaunchOverrides(args.orchestratorLaunchOverrides)
    const record: Workstream = {
      id,
      schemaVersion: 1,
      name,
      slug: folder.slug,
      ownerHostId: book.hostId,
      createdAt: at,
      updatedAt: at,
      archivedAt: null,
      tracker,
      branchBase: workstreamBranchBase(await ports.branchPrefix(folder.folderPath), folder.slug),
      settings: { workerCap: 4, defaultWorkerAgent: null, liaisonEnabled: true },
      home: {
        hostId: book.hostId,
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
      ...(args.origin ? { origin: args.origin } : {}),
      ...(args.workerBase ? { workerBase: args.workerBase } : {})
    }
    // persisted before the launch so a failed launch never loses the record
    await book.insert(record)
    if (journaled) {
      await book.journal.finish(journaled.stepKey)
    }
    return { id, folder }
  } catch (error) {
    if (!journaled) {
      await discardPartialCreate(ports, folder.folderPath, homeWorkspaceId)
    }
    throw error
  }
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
    private readonly ports: WorkstreamPorts
  ) {
    this.deps = { book, ports }
    this.liaison = new WorkstreamLiaisonLifecycle(book, ports)
  }

  create(input: WorkstreamCreateParams): Promise<Workstream> {
    return this.book.serialize(CREATE_LOCK, () => this.createLocked(input))
  }

  private recoveryDeps(): RecoveryDeps {
    return {
      ...this.deps,
      launchOrchestrator: (id, mode, brief) => this.launchOrchestrator(id, mode, brief),
      recoverLiaison: (id) => this.liaison.recoverMissingSeat(id)
    }
  }

  /** Finishes a half-made workflow-origin record in place; see `resumeCreateRecord`. */
  resumeCreate(id: string, options: ResumeCreateOptions = {}): Promise<Workstream> {
    return resumeCreateRecord(this.recoveryDeps(), id, options)
  }

  /** Gives up on a half-made record only when all it started is proven gone. */
  abandonCreate(id: string): Promise<{ proven: boolean; remaining: string[] }> {
    return abandonCreateRecord(this.recoveryDeps(), id)
  }

  private async createLocked(input: WorkstreamCreateParams): Promise<Workstream> {
    const { origin } = input
    const earlier = origin ? findRecordByOrigin(this.book.all(), origin.stepKey) : null
    if (origin && earlier) {
      if (earlier.archivedAt === null) {
        return this.resumeCreate(earlier.id, { attempt: origin.attempt })
      }
      if ((earlier.origin?.attempt ?? 0) >= origin.attempt) {
        return structuredClone(earlier)
      }
      return this.reopenForRetry(earlier.id, origin)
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
          orchestratorAgent: input.orchestratorAgent
        })
      : undefined
    const { id, folder } = await provisionRecord(this.deps, {
      name,
      tracker,
      details,
      orchestratorAgent: input.orchestratorAgent,
      orchestratorModel: input.orchestratorModel ?? null,
      orchestratorLaunchOverrides: input.orchestratorLaunchOverrides,
      ...(origin ? { origin } : {}),
      ...(input.workerBase ? { workerBase: input.workerBase } : {}),
      ...(journaled ? { journaled } : {})
    })
    const brief = await readWorkstreamDoc(folder.folderPath, 'brief')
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

  /** A Retry of an ended workstream step: reopen the record under the new attempt. */
  private async reopenForRetry(id: string, origin: WorkflowOrigin): Promise<Workstream> {
    await this.reopen(id, { origin })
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
    const preamble = buildOrchestratorPreamble({
      workstreamName: record.name,
      folderPath: record.home.folderPath,
      mode,
      workerCap: record.settings.workerCap,
      liaison: record.settings.liaisonEnabled ?? false,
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
  closeCommit(id: string, removeWorkspaceKeys: readonly string[]): Promise<Workstream> {
    return this.book.serialize(id, async () => {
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
      const liaisonWasLive = (current.liaison?.state ?? 'stopped') !== 'stopped'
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
        draft.archivedAt = this.book.now().toISOString()
        this.book.pushActivity(
          draft,
          'closed',
          stoppedWorkers > 0
            ? `Workstream closed; stopped ${stoppedWorkers} live ${stoppedWorkers === 1 ? 'worker' : 'workers'}`
            : 'Workstream closed',
          null
        )
      })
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
   * Retry passes the step's new `origin`, which is stored in the same commit.
   */
  reopen(id: string, options: { origin?: WorkflowOrigin } = {}): Promise<Workstream> {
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
        if (options.origin) {
          draft.origin = options.origin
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
