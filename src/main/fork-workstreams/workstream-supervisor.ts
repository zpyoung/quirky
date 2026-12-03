import type { WorkspaceKey } from '../../shared/folder-workspace-types'
import { buildLiaisonPreamble } from '../../shared/fork-workstreams/liaison-preamble'
import { buildOrchestratorPreamble } from '../../shared/fork-workstreams/orchestrator-preamble'
import type { LiaisonSignal } from '../../shared/fork-workstreams/workstream-decision-types'
import type { Todo, Workstream } from '../../shared/fork-workstreams/workstream-types'
import { RemoteMemberReconciler } from './workstream-remote-member-reconcile'
import type {
  EscalationWorkerLifecycle,
  LiaisonPatch,
  OrchestratorDeath,
  OrchestratorPatch,
  OrchestratorRuntime,
  SupervisedWorkstreams,
  TerminalWorkerWait,
  WorkstreamAgentRole,
  WorkstreamSignal,
  WorkstreamSignalKind,
  WorkstreamSignalMailbox,
  WorkstreamSignalTarget,
  WorkstreamSupervisorDeps
} from './workstream-service-ports'

/** The kinds #768 already sends, which collapse into an unread wake with the same subject. */
const DEDUPED_SIGNAL_KINDS: ReadonlySet<WorkstreamSignalKind> = new Set([
  'worker-needs-input',
  'worker-stopped',
  'todo-changed',
  'escalation-settled',
  'member-changed'
])

export type {
  EscalationWorkerLifecycle,
  LiaisonPatch,
  OrchestratorDeath,
  OrchestratorPatch,
  OrchestratorRuntime,
  SupervisedWorkstreams,
  WorkstreamSignal,
  WorkstreamSignalKind,
  WorkstreamSignalMailbox,
  WorkstreamSignalTarget,
  WorkstreamSupervisorDeps
}

export const MAX_ORCHESTRATOR_RESTARTS = 3
export const ORCHESTRATOR_RESTART_WINDOW_MS = 10 * 60_000
export const WORKER_EXIT_GRACE_MS = 5_000
export const TERMINAL_WAIT_POLL_MS = 15_000
/** Lets a deliberate close finish archiving before its exit reads as a death. */
export const ORCHESTRATOR_DEATH_SETTLE_MS = 2_000

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function todoSignalSummary(todo: Todo | null): string {
  if (todo === null) {
    return 'You reordered the todos'
  }
  return todo.createdAt === todo.updatedAt
    ? `You added a todo: ${todo.text}`
    : `You changed a todo: ${todo.text}`
}

/**
 * Turns what happens around a workstream into wakes for its orchestrator and liaison and keeps
 * both alive: worker and user events become `workstream_signal` mail, and a dead session of either
 * is resumed, else replaced, within its own restart budget.
 */
export class WorkstreamSupervisor {
  private readonly unreadByKey = new Map<string, string>()
  private readonly restarting = new Set<string>()
  private readonly seenActivity = new Map<string, string>()
  private readonly pendingExitTimers = new Set<{ cancel(): void }>()
  private stopChanges: (() => void) | null = null
  private waitingTerminals = new Set<string>()
  private waitPoll: { cancel(): void } | null = null
  private readonly remoteReconciler: RemoteMemberReconciler | null

  constructor(private readonly deps: WorkstreamSupervisorDeps) {
    const { memberExists } = deps
    this.remoteReconciler = memberExists
      ? new RemoteMemberReconciler({
          service: deps.service,
          memberExists,
          isShuttingDown: () => deps.isShuttingDown(),
          now: () => deps.now()
        })
      : null
  }

  /** Starts following record changes, for the member-changed wake. */
  async start(): Promise<void> {
    this.stopChanges ??= this.deps.service.onChanged((id) => this.noteRecordChanged(id))
    for (const record of await this.activeRecords()) {
      this.seenActivity.set(record.id, this.lastActivityKey(record))
    }
    this.scheduleTerminalWaitPoll()
  }

  stop(): void {
    this.stopChanges?.()
    this.stopChanges = null
    this.waitPoll?.cancel()
    this.waitPoll = null
    for (const timer of this.pendingExitTimers) {
      timer.cancel()
    }
    this.pendingExitTimers.clear()
  }

  /**
   * Enqueues a wake for the orchestrator, or for the liaison on its own Run. The #768 kinds are
   * skipped while an earlier one for the same `(kind, subject)` is still unread; every other kind
   * is distinct news.
   */
  signal(
    workstreamId: string,
    signal: WorkstreamSignal | LiaisonSignal,
    target: WorkstreamSignalTarget = 'orchestrator'
  ): void {
    const record = this.recordOrNull(workstreamId)
    if (!record || record.archivedAt !== null) {
      return
    }
    const runId = target === 'liaison' ? record.liaison?.runId : record.runId
    if (!runId) {
      return
    }
    const deduped = DEDUPED_SIGNAL_KINDS.has(signal.kind)
    const key = `${runId}|${signal.kind}|${signal.subject}`
    if (deduped) {
      const earlier = this.unreadByKey.get(key)
      if (earlier !== undefined && this.deps.mailbox.isUnread(earlier)) {
        return
      }
    }
    try {
      const messageId = this.deps.mailbox.enqueue({ runId, workstreamId, signal })
      if (deduped) {
        this.unreadByKey.set(key, messageId)
      }
    } catch (error) {
      console.warn(`[workstreams] could not wake the ${target}`, workstreamId, error)
    }
  }

  /** The service's user todo edit hook; `null` is a reorder. */
  onUserTodoChange = (workstreamId: string, todo: Todo | null): void => {
    this.signal(workstreamId, {
      kind: 'todo-changed',
      subject: todo?.id ?? 'reorder',
      summary: todoSignalSummary(todo)
    })
  }

  /** A chat session reported it needs the user. Only member workers wake the orchestrator. */
  async onWorkerNeedsInput(sessionId: string): Promise<void> {
    const found = await this.findMemberWorker(sessionId)
    if (found) {
      this.signal(found.id, {
        kind: 'worker-needs-input',
        subject: sessionId,
        summary: `Worker ${sessionId} in ${found.workspaceKey} needs input`
      })
    }
  }

  /**
   * A terminal worker has no turn events, so its prompt waits are polled: the orchestrator is woken
   * once when a member worker starts waiting, and again only after it stops and waits anew.
   */
  async pollTerminalWaits(): Promise<void> {
    const observe = this.deps.terminalWorkersWaiting
    if (!observe) {
      return
    }
    const stillWaiting = new Set<string>()
    for (const record of await this.activeRecords()) {
      const prefix = `${record.id}|`
      let workers: TerminalWorkerWait[]
      try {
        workers = await observe(record.runId)
      } catch (error) {
        console.warn('[workstreams] could not observe terminal workers', record.id, error)
        for (const key of this.waitingTerminals) {
          if (key.startsWith(prefix)) {
            stillWaiting.add(key)
          }
        }
        continue
      }
      for (const worker of workers) {
        const workspaceKey = worker.workspaceKey
        if (
          !worker.waiting ||
          !workspaceKey ||
          !record.members.some((member) => member.workspaceKey === workspaceKey)
        ) {
          continue
        }
        const key = `${prefix}${worker.dispatchId}`
        stillWaiting.add(key)
        if (!this.waitingTerminals.has(key)) {
          this.signal(record.id, {
            kind: 'worker-needs-input',
            subject: worker.dispatchId,
            summary: `Worker ${worker.dispatchId} in ${workspaceKey} needs input`
          })
        }
      }
    }
    this.waitingTerminals = stillWaiting
  }

  private scheduleTerminalWaitPoll(): void {
    if ((!this.deps.terminalWorkersWaiting && !this.deps.memberExists) || this.waitPoll) {
      return
    }
    this.waitPoll = this.deps.setTimer(() => {
      this.waitPoll = null
      void this.pollTerminalWaits()
        .catch((error: unknown) => console.warn('[workstreams] terminal wait poll failed', error))
        .then(() => this.reconcileRemoteMembers())
        .catch((error: unknown) => console.warn('[workstreams] remote member check failed', error))
        .finally(() => {
          if (this.stopChanges) {
            this.scheduleTerminalWaitPoll()
          }
        })
    }, TERMINAL_WAIT_POLL_MS)
  }

  /** Re-checks members on paired runtimes; see `RemoteMemberReconciler`. */
  async reconcileRemoteMembers(): Promise<void> {
    await this.remoteReconciler?.reconcile(() => this.activeRecords())
  }

  /** A worker's turn moved on, so a question it was waiting on has been answered where it sits. */
  onWorkerTurnProgress(sessionId: string): void {
    this.deps.escalations.workerResolved(sessionId)
  }

  /** A session died: settle escalations on a worker, watch for an unreported exit, or restart an orchestrator or liaison. */
  async onSessionDeath(sessionId: string): Promise<void> {
    this.deps.escalations.workerEnded(sessionId)
    const exitedAt = this.deps.now()
    const actives = await this.activeRecords()
    const orchestrated = actives.find((record) => record.orchestrator.agentSessionId === sessionId)
    const liaised = actives.find((record) => record.liaison?.agentSessionId === sessionId)
    const supervised = orchestrated
      ? { record: orchestrated, role: 'orchestrator' as const }
      : liaised
        ? { record: liaised, role: 'liaison' as const }
        : null
    if (supervised) {
      const timer = this.deps.setTimer(() => {
        this.pendingExitTimers.delete(timer)
        void this.restartIfDead(supervised.record.id, sessionId, supervised.role)
      }, ORCHESTRATOR_DEATH_SETTLE_MS)
      this.pendingExitTimers.add(timer)
      return
    }
    const found = await this.findMemberWorker(sessionId)
    if (!found) {
      return
    }
    const timer = this.deps.setTimer(() => {
      this.pendingExitTimers.delete(timer)
      this.signalUnreportedExit(found.id, sessionId, exitedAt)
    }, WORKER_EXIT_GRACE_MS)
    this.pendingExitTimers.add(timer)
  }

  /** On app start: every active workstream whose orchestrator or liaison is already dead gets the same treatment. */
  async checkAll(): Promise<void> {
    for (const record of await this.activeRecords()) {
      const sessionId = record.orchestrator.agentSessionId
      if (sessionId && record.orchestrator.state !== 'stopped') {
        await this.restartIfDead(record.id, sessionId, 'orchestrator')
      }
      const liaisonSessionId = record.liaison?.agentSessionId
      if (liaisonSessionId && record.liaison?.state !== 'stopped') {
        await this.restartIfDead(record.id, liaisonSessionId, 'liaison')
      }
    }
  }

  private signalUnreportedExit(workstreamId: string, sessionId: string, exitedAt: number): void {
    const record = this.recordOrNull(workstreamId)
    if (!record || this.deps.workerExitReported({ runId: record.runId, sessionId, exitedAt })) {
      return
    }
    this.signal(workstreamId, {
      kind: 'worker-stopped',
      subject: sessionId,
      summary: `Worker ${sessionId} stopped without reporting done`
    })
  }

  private async restartIfDead(
    workstreamId: string,
    sessionId: string,
    role: WorkstreamAgentRole
  ): Promise<void> {
    const restartKey = `${role}|${workstreamId}`
    if (this.deps.isShuttingDown() || this.restarting.has(restartKey)) {
      return
    }
    const record = this.recordOrNull(workstreamId)
    const current = record ? this.agentOf(record, role) : null
    if (
      !record ||
      !current ||
      record.archivedAt !== null ||
      current.agentSessionId !== sessionId ||
      current.state === 'stopped' ||
      (role === 'liaison' && record.settings.liaisonEnabled !== true)
    ) {
      return
    }
    const death = this.deps.orchestrator.deathOf(sessionId)
    if (!death.dead || death.ownedElsewhere) {
      return
    }
    this.restarting.add(restartKey)
    try {
      await this.restart(record, role)
    } catch (error) {
      console.warn(`[workstreams] ${role} restart failed`, workstreamId, error)
    } finally {
      this.restarting.delete(restartKey)
    }
  }

  private agentOf(
    record: Workstream,
    role: WorkstreamAgentRole
  ): { agent: string; model: string | null; agentSessionId: string | null; state: string } | null {
    return role === 'orchestrator' ? record.orchestrator : (record.liaison ?? null)
  }

  private async restart(record: Workstream, role: WorkstreamAgentRole): Promise<void> {
    const target = role === 'orchestrator' ? record.orchestrator : record.liaison
    if (!target) {
      return
    }
    const runId = role === 'orchestrator' ? record.runId : (record.liaison?.runId ?? '')
    const update = (patch: OrchestratorPatch): Promise<Workstream> =>
      role === 'orchestrator'
        ? this.deps.service.updateOrchestrator(record.id, patch)
        : this.deps.service.updateLiaison(record.id, patch)
    const activity = role === 'orchestrator' ? 'orchestrator-restarted' : 'liaison-restarted'
    const now = this.deps.now()
    const recent = target.restarts.filter(
      (at) => now - Date.parse(at) < ORCHESTRATOR_RESTART_WINDOW_MS
    )
    if (recent.length >= MAX_ORCHESTRATOR_RESTARTS) {
      await update({ state: 'stopped', restarts: recent })
      await this.note(
        record.id,
        activity,
        `The ${role} stopped ${MAX_ORCHESTRATOR_RESTARTS} times in ${ORCHESTRATOR_RESTART_WINDOW_MS / 60_000} minutes, so it was left stopped`
      )
      return
    }
    const restarts = [...recent, new Date(now).toISOString()]
    const { agent, model, agentSessionId } = target
    const homeWorkspaceKey = record.home.workspaceKey
    await update({ state: 'restarting', restarts })

    const providerSessionId = agentSessionId
      ? this.deps.orchestrator.providerConversationOf(agentSessionId)
      : null
    let resumed: { sessionId: string; providerSessionId: string } | null = null
    if (providerSessionId) {
      const sessionId = this.deps.orchestrator.mintSessionId(agent)
      try {
        this.deps.orchestrator.rebindCoordinator(runId, sessionId)
        await this.deps.orchestrator.resume({
          agent,
          model,
          homeWorkspaceKey,
          sessionId,
          providerSessionId,
          ...(role === 'liaison' ? { role } : {})
        })
        resumed = { sessionId, providerSessionId }
      } catch (error) {
        console.warn(`[workstreams] ${role} resume failed`, record.id, errorMessage(error))
      }
    }
    if (resumed) {
      await update({
        agentSessionId: resumed.sessionId,
        providerSessionId: resumed.providerSessionId,
        state: 'running'
      })
      await this.note(record.id, activity, `The ${role} was resumed`)
      return
    }
    const sessionId = this.deps.orchestrator.mintSessionId(agent)
    try {
      this.deps.orchestrator.rebindCoordinator(runId, sessionId)
      await this.deps.orchestrator.launchFresh({
        agent,
        model,
        homeWorkspaceKey,
        sessionId,
        prompt: this.restartPreamble(record, role),
        ...(role === 'liaison' ? { role } : {})
      })
    } catch (error) {
      await update({ agentSessionId: sessionId, providerSessionId: null, state: 'stopped' })
      await this.note(
        record.id,
        activity,
        `The ${role} could not be restarted: ${errorMessage(error)}`
      )
      return
    }
    await update({ agentSessionId: sessionId, providerSessionId: null, state: 'running' })
    await this.note(
      record.id,
      activity,
      role === 'orchestrator' ? 'A fresh orchestrator took over' : 'A fresh liaison took over'
    )
  }

  private restartPreamble(record: Workstream, role: WorkstreamAgentRole): string {
    return role === 'orchestrator'
      ? buildOrchestratorPreamble({
          workstreamName: record.name,
          folderPath: record.home.folderPath,
          mode: 'restart',
          workerCap: record.settings.workerCap,
          liaison: record.settings.liaisonEnabled ?? false
        })
      : buildLiaisonPreamble({
          workstreamName: record.name,
          folderPath: record.home.folderPath,
          mode: 'restart'
        })
  }

  private async note(
    workstreamId: string,
    kind: Workstream['activity'][number]['kind'],
    summary: string
  ): Promise<void> {
    try {
      await this.deps.service.appendActivity(workstreamId, {
        at: new Date(this.deps.now()).toISOString(),
        kind,
        summary,
        subject: null
      })
    } catch (error) {
      console.warn('[workstreams] could not record activity', workstreamId, error)
    }
  }

  private noteRecordChanged(id: string): void {
    const record = this.recordOrNull(id)
    if (!record || record.archivedAt !== null) {
      this.seenActivity.delete(id)
      return
    }
    const previous = this.seenActivity.get(id)
    this.seenActivity.set(id, this.lastActivityKey(record))
    if (previous === undefined) {
      return
    }
    const seenAt = record.activity.findLastIndex((entry) => this.activityKey(entry) === previous)
    for (const entry of record.activity.slice(seenAt + 1)) {
      if (entry.kind === 'member-detached' || this.isUserAttach(record, entry)) {
        this.signal(id, {
          kind: 'member-changed',
          subject: entry.subject ?? entry.kind,
          summary: `You ${entry.kind === 'member-attached' ? 'attached' : 'detached'} ${entry.subject ?? 'a member'}`
        })
      }
    }
  }

  private isUserAttach(record: Workstream, entry: Workstream['activity'][number]): boolean {
    return (
      entry.kind === 'member-attached' &&
      record.members.some(
        (member) => member.workspaceKey === entry.subject && member.addedBy === 'user'
      )
    )
  }

  private activityKey(entry: Workstream['activity'][number]): string {
    return `${entry.at}|${entry.kind}|${entry.subject ?? ''}`
  }

  private lastActivityKey(record: Workstream): string {
    const last = record.activity.at(-1)
    return last ? this.activityKey(last) : ''
  }

  private async findMemberWorker(
    sessionId: string
  ): Promise<{ id: string; workspaceKey: WorkspaceKey } | null> {
    const actives = await this.activeRecords()
    if (
      actives.some(
        (record) =>
          record.orchestrator.agentSessionId === sessionId ||
          record.liaison?.agentSessionId === sessionId
      )
    ) {
      return null
    }
    const workspace = await this.deps.sessionWorkspace(sessionId)
    if (!workspace) {
      return null
    }
    const owner = actives.find((record) =>
      record.members.some(
        (member) =>
          member.hostId === workspace.hostId && member.workspaceKey === workspace.workspaceKey
      )
    )
    return owner ? { id: owner.id, workspaceKey: workspace.workspaceKey } : null
  }

  private recordOrNull(id: string): Workstream | null {
    try {
      return this.deps.service.get(id).workstream
    } catch {
      return null
    }
  }

  private async activeRecords(): Promise<Workstream[]> {
    const summaries = await this.deps.service.list({})
    return summaries
      .map((summary) => this.recordOrNull(summary.id))
      .filter((record): record is Workstream => record !== null && record.archivedAt === null)
  }
}
