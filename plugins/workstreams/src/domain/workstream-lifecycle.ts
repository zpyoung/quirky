import { randomUUID } from 'node:crypto'
import type { Context } from '@quirky/plugin-sdk'
import type { ScopeSnapshot } from '../contracts/scope-v1'
import type { WorkstreamsDb } from '../store/workstreams-db'
import { markCoordinatorStarting, saveCoordinatorLaunch } from './coordinator-launch'
import { orchestratorLaunchFailure } from './workstream-launch-failure'
import {
  attachWorkstreamMember,
  detachWorkstreamMember,
  reopenWorkstreamRecord
} from './workstream-membership'
import {
  allocateMemberBranch,
  buildOrchestratorPreamble,
  buildSeedDocuments,
  slugifyWorkstreamName,
  type TrackerLink,
  type WorkstreamMember,
  type WorkstreamRecord
} from './workstream-types'

const ORCHESTRATOR_STARTUP_INTERRUPTED =
  'Orchestrator startup was interrupted. A session may still be running; check running sessions before restarting.'

const MAX_HOME_FOLDER_ATTEMPTS = 1000

export type LifecyclePorts = {
  projects?: Pick<Context['projects'], 'catalog'>
  workspaces?: Context['workspaces']
  sessions?: Context['sessions']
  executionLeases?: Context['executionLeases']
}

export type CreateWorkstreamInput = {
  operationId: string
  projectKey: string
  ownerHostId?: string
  name: string
  goal?: string
  orchestratorAgent?: string
  orchestratorModel?: string | null
  liaisonEnabled?: boolean
  liaisonAgent?: string
  liaisonModel?: string | null
  branchPrefix?: string
  workerCap?: number
  tracker?: TrackerLink | null
  initialRepos?: { repoId: string; hostId?: string; baseRef?: string; label?: string }[]
  attachedWorkspaces?: {
    workspaceId: string
    hostId: string
    label: string
    isFolder: boolean
    repoId?: string | null
    branch?: string | null
  }[]
  launchOrchestrator?: boolean
}

export type CreateWorkstreamOutcome =
  | { status: 'created'; workstream: WorkstreamRecord }
  | { status: 'refused'; code: string; reason: string }

/** Owns Workstream creation, home seeding, membership, branch allocation, restricted scopes, and reopen. */
export class WorkstreamLifecycle {
  private readonly pendingLaunches = new Map<WorkstreamRecord, Promise<void>>()
  private disposed = false

  constructor(
    private readonly db: WorkstreamsDb,
    private readonly ports: LifecyclePorts,
    private readonly nowMs: () => number = () => Date.now()
  ) {}

  toScopeSnapshot(ws: WorkstreamRecord): ScopeSnapshot {
    return {
      scopeId: ws.id,
      owner: ws.ownerHostId,
      projectKey: ws.projectKey,
      active: ws.status === 'active',
      restricted: ws.restricted,
      listedInWorkstreams: !ws.restricted,
      lifecycleEpoch: ws.lifecycleEpoch,
      membershipRevision: ws.membershipRevision,
      orchestratorSessionId: ws.orchestratorSessionId,
      members: ws.members.map((m) => ({
        memberKey: m.memberKey,
        workspaceId:
          m.workspaceId.startsWith('worktree:') || m.workspaceId.startsWith('folder:')
            ? m.workspaceId
            : `${m.isFolder ? 'folder' : 'worktree'}:${m.workspaceId}`,
        hostId: m.hostId,
        repoId: m.repoId,
        label: m.label,
        kind: m.isFolder ? 'folder' : 'git',
        ownership: m.kind,
        remote: m.hostId !== 'local'
      })),
      capabilities: {
        canExpandMembers: !ws.restricted,
        canUseLiaison: ws.liaisonEnabled,
        canReopen: !ws.restricted,
        workerLimit: ws.workerCap,
        supportsRemoteWorkers: true
      }
    }
  }

  private uniqueSlug(name: string, taken: ReadonlySet<string>): string {
    const base = slugifyWorkstreamName(name)
    if (!taken.has(base)) {
      return base
    }
    for (let i = 2; i < 1000; i += 1) {
      const candidate = `${base}-${i}`
      if (!taken.has(candidate)) {
        return candidate
      }
    }
    return `${base}-${this.nowMs()}`
  }

  async create(input: CreateWorkstreamInput): Promise<CreateWorkstreamOutcome> {
    if (this.disposed) {
      throw new Error('stale_generation')
    }
    const prior = this.db.getReceipt(input.projectKey, input.operationId)
    if (prior) {
      return prior.result as CreateWorkstreamOutcome
    }

    const now = this.nowMs()
    const id = `ws_${randomUUID().replace(/-/g, '').slice(0, 12)}`
    const takenSlugs = new Set(
      this.db
        .listWorkstreams(input.projectKey, { includeArchived: true, includeRestricted: true })
        .map((ws) => ws.slug)
    )
    let slug = this.uniqueSlug(input.name, takenSlugs)
    const branchPrefix = input.branchPrefix ?? 'ws'
    const goal = input.goal ?? ''
    const tracker = input.tracker ?? null

    // Check attached workspace claims before creating any external resources.
    for (const attached of input.attachedWorkspaces ?? []) {
      const holder = this.db.findActiveWorkspaceHolder(attached.workspaceId)
      if (holder) {
        const refused: CreateWorkstreamOutcome = {
          status: 'refused',
          code: 'workspace_claimed',
          reason: `Workspace ${attached.workspaceId} is already active in workstream ${holder.name} (${holder.id}).`
        }
        this.db.saveReceipt(input.projectKey, input.operationId, 'workstream.create', refused, now)
        return refused
      }
    }

    const createdResources: WorkstreamRecord['createdResources'] = []
    const members: WorkstreamMember[] = []
    let homeWorkspaceId: string | null = null
    let homePath: string | null = null

    if (this.ports.workspaces) {
      const { workspaces } = this.ports
      const createHome = (operationId: string) =>
        workspaces.createFolder({
          operationId,
          projectKey: input.projectKey,
          name: slug,
          seedFiles: buildSeedDocuments({ name: input.name, goal, tracker })
        })
      let folderRes = await createHome(`${input.operationId}:home`)
      // the host keeps every project's home folders in one place, so another project can hold the name.
      for (
        let attempt = 2;
        folderRes.status === 'refused' &&
        folderRes.code === 'already_exists' &&
        attempt <= MAX_HOME_FOLDER_ATTEMPTS;
        attempt += 1
      ) {
        takenSlugs.add(slug)
        slug = this.uniqueSlug(input.name, takenSlugs)
        folderRes = await createHome(`${input.operationId}:home:${attempt}`)
      }
      if (folderRes.status !== 'created') {
        const refused: CreateWorkstreamOutcome = {
          status: 'refused',
          code: folderRes.code,
          reason: folderRes.reason
        }
        this.db.saveReceipt(input.projectKey, input.operationId, 'workstream.create', refused, now)
        return refused
      }
      homeWorkspaceId = folderRes.workspaceId
      homePath = folderRes.path
      createdResources.push({
        kind: 'folder',
        workspaceId: folderRes.workspaceId,
        hostId: folderRes.hostId
      })
      members.push({
        memberKey: `home:${slug}`,
        kind: 'home',
        workspaceId: folderRes.workspaceId,
        hostId: folderRes.hostId,
        repoId: null,
        branch: null,
        label: `${input.name} (Home)`,
        isFolder: true,
        attachedAt: now,
        createdByOpId: input.operationId
      })
    }

    const usedBranches = new Set<string>()
    for (const [idx, repoReq] of (input.initialRepos ?? []).entries()) {
      if (!this.ports.workspaces) {
        continue
      }
      let createdBranch = allocateMemberBranch(branchPrefix, slug, usedBranches)
      let wtRes = await this.ports.workspaces.createWorktree({
        operationId: `${input.operationId}:wt:${idx}`,
        projectKey: input.projectKey,
        repoId: repoReq.repoId,
        branch: createdBranch,
        baseRef: repoReq.baseRef,
        hostId: repoReq.hostId
      })
      if (wtRes.status === 'refused' && wtRes.code === 'branch_exists') {
        usedBranches.add(createdBranch)
        createdBranch = allocateMemberBranch(branchPrefix, slug, usedBranches)
        wtRes = await this.ports.workspaces.createWorktree({
          operationId: `${input.operationId}:wt:${idx}:retry`,
          projectKey: input.projectKey,
          repoId: repoReq.repoId,
          branch: createdBranch,
          baseRef: repoReq.baseRef,
          hostId: repoReq.hostId
        })
      }
      if (wtRes.status === 'created') {
        usedBranches.add(wtRes.branch)
        createdResources.push({
          kind: 'worktree',
          workspaceId: wtRes.workspaceId,
          hostId: wtRes.hostId
        })
        members.push({
          memberKey: `repo:${repoReq.repoId}:${idx}`,
          kind: 'owned',
          workspaceId: wtRes.workspaceId,
          hostId: wtRes.hostId,
          repoId: repoReq.repoId,
          branch: wtRes.branch,
          label: repoReq.label ?? repoReq.repoId,
          isFolder: false,
          attachedAt: now,
          createdByOpId: input.operationId
        })
      }
    }

    for (const [idx, attached] of (input.attachedWorkspaces ?? []).entries()) {
      members.push({
        memberKey: `attached:${idx}:${attached.workspaceId}`,
        kind: 'attached',
        workspaceId: attached.workspaceId,
        hostId: attached.hostId,
        repoId: attached.repoId ?? null,
        branch: attached.branch ?? null,
        label: attached.label,
        isFolder: attached.isFolder,
        attachedAt: now,
        createdByOpId: null
      })
    }

    const record: WorkstreamRecord = {
      id,
      slug,
      projectKey: input.projectKey,
      ownerHostId: input.ownerHostId ?? 'local',
      name: input.name,
      goal,
      status: 'active',
      restricted: false,
      lifecycleEpoch: 1,
      revision: 1,
      membershipRevision: 1,
      homeWorkspaceId,
      homePath,
      orchestratorAgent: input.orchestratorAgent ?? 'claude',
      orchestratorModel: input.orchestratorModel ?? null,
      orchestratorSessionId: null,
      orchestratorRestartCount: 0,
      liaisonEnabled: input.liaisonEnabled ?? false,
      liaisonAgent: input.liaisonAgent ?? 'claude',
      liaisonModel: input.liaisonModel ?? null,
      liaisonSessionId: null,
      branchPrefix,
      workerCap: Math.max(1, Math.min(input.workerCap ?? 4, 32)),
      tracker,
      stopReason: null,
      createdResources,
      members,
      todos: [],
      activity: [
        {
          id: `act_${randomUUID().slice(0, 8)}`,
          kind: 'lifecycle',
          actor: 'owner',
          summary: `Workstream "${input.name}" created`,
          payload: null,
          createdAt: now
        }
      ],
      decisions: [],
      rules: [],
      summary: null,
      sessions: [],
      createdAt: now,
      updatedAt: now,
      archivedAt: null
    }

    const outcome: CreateWorkstreamOutcome = { status: 'created', workstream: record }
    // the creation receipt must survive a slow or interrupted agent launch.
    const claimed = this.db.transaction(() => {
      if (this.db.getReceipt(input.projectKey, input.operationId)) {
        return 'replayed'
      }
      for (const m of record.members) {
        if (!this.db.claimWorkspace(m.workspaceId, record.id, record.projectKey, now)) {
          return false
        }
      }
      this.db.insertWorkstream(record)
      this.db.saveReceipt(input.projectKey, input.operationId, 'workstream.create', outcome, now)
      return true
    })

    if (claimed === 'replayed') {
      return this.create(input)
    }
    if (!claimed) {
      const refused: CreateWorkstreamOutcome = {
        status: 'refused',
        code: 'workspace_claimed',
        reason: 'A selected workspace was claimed concurrently.'
      }
      this.db.saveReceipt(input.projectKey, input.operationId, 'workstream.create', refused, now)
      return refused
    }

    if (input.launchOrchestrator !== false && this.ports.sessions && record.homeWorkspaceId) {
      if (this.disposed) {
        saveCoordinatorLaunch(this.db, this.nowMs, record, null, ORCHESTRATOR_STARTUP_INTERRUPTED)
      } else {
        // send the host call before returning, while this invocation still authorizes it.
        const completion = this.launchOrchestrator(input.operationId, record)
          .catch((error: unknown) =>
            console.error('Could not save orchestrator launch outcome', error)
          )
          .finally(() => this.pendingLaunches.delete(record))
        this.pendingLaunches.set(record, completion)
      }
    }
    return outcome
  }

  /** Keeps the store available until all already-started launches have settled. */
  async whenIdle(): Promise<void> {
    await Promise.all(this.pendingLaunches.values())
  }

  /** Records interrupted startup before the owning worker closes its store. */
  dispose(): void {
    if (this.disposed) {
      return
    }
    this.disposed = true
    for (const record of this.pendingLaunches.keys()) {
      saveCoordinatorLaunch(this.db, this.nowMs, record, null, ORCHESTRATOR_STARTUP_INTERRUPTED)
    }
  }

  private async launchOrchestrator(operationId: string, record: WorkstreamRecord): Promise<void> {
    if (!this.ports.sessions || !record.homeWorkspaceId) {
      return
    }
    let launched: Awaited<ReturnType<Context['sessions']['launch']>> | null = null
    let reason: string | null = null
    markCoordinatorStarting(record.id)
    try {
      launched = await this.ports.sessions.launch({
        operationId: `${operationId}:orchestrator`,
        projectKey: record.projectKey,
        workspaceId: record.homeWorkspaceId,
        hostId: record.ownerHostId,
        agent: record.orchestratorAgent,
        model: record.orchestratorModel,
        title: `${record.name} · Orchestrator`,
        systemPrompt: buildOrchestratorPreamble(record),
        prompt: record.goal || `Coordinate workstream ${record.name}.`
      })
      reason = orchestratorLaunchFailure(launched)
    } catch (error) {
      reason = `Orchestrator startup could not be confirmed. ${error instanceof Error ? error.message : String(error)} Check running sessions before restarting.`
    }
    if (!this.disposed) {
      saveCoordinatorLaunch(this.db, this.nowMs, record, launched, reason)
    }
  }

  /** Creates a temporary restricted single-member execution scope (used by Pipelines one-off runs). */
  createRestrictedScope(input: {
    operationId: string
    projectKey: string
    workspaceId: string
    hostId: string
    workspaceLabel: string
    goal: string
    workerLimit: number
  }): CreateWorkstreamOutcome {
    const prior = this.db.getReceipt(input.projectKey, input.operationId)
    if (prior) {
      return prior.result as CreateWorkstreamOutcome
    }
    const now = this.nowMs()
    const id = `ws_ro_${randomUUID().replace(/-/g, '').slice(0, 10)}`
    const record: WorkstreamRecord = {
      id,
      slug: id,
      projectKey: input.projectKey,
      ownerHostId: input.hostId,
      name: input.workspaceLabel,
      goal: input.goal,
      status: 'active',
      restricted: true,
      lifecycleEpoch: 1,
      revision: 1,
      membershipRevision: 1,
      homeWorkspaceId: null,
      homePath: null,
      orchestratorAgent: 'claude',
      orchestratorModel: null,
      orchestratorSessionId: null,
      orchestratorRestartCount: 0,
      liaisonEnabled: false,
      liaisonAgent: 'claude',
      liaisonModel: null,
      liaisonSessionId: null,
      branchPrefix: 'ws',
      workerCap: Math.max(1, Math.min(input.workerLimit, 8)),
      tracker: null,
      stopReason: null,
      createdResources: [],
      members: [
        {
          memberKey: 'attached:0',
          kind: 'attached',
          workspaceId: input.workspaceId,
          hostId: input.hostId,
          repoId: null,
          branch: null,
          label: input.workspaceLabel,
          isFolder: input.workspaceId.startsWith('folder:'),
          attachedAt: now,
          createdByOpId: null
        }
      ],
      todos: [],
      activity: [],
      decisions: [],
      rules: [],
      summary: null,
      sessions: [],
      createdAt: now,
      updatedAt: now,
      archivedAt: null
    }
    const claimed = this.db.transaction(() => {
      if (!this.db.claimWorkspace(input.workspaceId, record.id, record.projectKey, now)) {
        return false
      }
      this.db.insertWorkstream(record)
      return true
    })
    const outcome: CreateWorkstreamOutcome = claimed
      ? { status: 'created', workstream: record }
      : {
          status: 'refused',
          code: 'workspace_claimed',
          reason: `Workspace ${input.workspaceId} is already claimed by another active scope.`
        }
    this.db.saveReceipt(input.projectKey, input.operationId, 'scope.restricted', outcome, now)
    return outcome
  }

  attachMember(input: Parameters<typeof attachWorkstreamMember>[2]) {
    return attachWorkstreamMember(this.db, this.nowMs, input)
  }

  detachMember(input: Parameters<typeof detachWorkstreamMember>[2]) {
    return detachWorkstreamMember(this.db, this.nowMs, input)
  }

  reopen(input: { projectKey: string; workstreamId: string }) {
    return reopenWorkstreamRecord(this.db, this.ports, this.nowMs, input)
  }
}
