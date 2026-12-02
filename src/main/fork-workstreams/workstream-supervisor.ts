import type { WorkspaceKey } from '../../shared/folder-workspace-types'
import { parseWorkspaceKey } from '../../shared/workspace-scope'
import { buildOrchestratorPreamble } from '../../shared/fork-workstreams/orchestrator-preamble'
import type { OrchestratorPatch } from './workstream-service'
import type { TerminalWorkerWait } from './workstream-service-ports'
import type {
  Todo,
  Workstream,
  WorkstreamSummary
} from '../../shared/fork-workstreams/workstream-types'

export type WorkstreamSignalKind =
  | 'worker-needs-input'
  | 'worker-stopped'
  | 'todo-changed'
  | 'escalation-settled'
  | 'member-changed'

/** What a wake tells the orchestrator: ids and one line, never a transcript. */
export type WorkstreamSignal = {
  kind: WorkstreamSignalKind
  /** What the signal is about, so a repeat of the same news can collapse into the unread one. */
  subject: string
  summary: string
  /** Who settled an escalation. */
  by?: 'user' | 'worker'
  answer?: { optionId?: string; text?: string }
}

/** The orchestrator's durable mailbox, where a wake lands and is later read. */
export type WorkstreamSignalMailbox = {
  /** Writes the wake to the workstream Run's coordinator and returns the message id. */
  enqueue(args: { runId: string; workstreamId: string; signal: WorkstreamSignal }): string
  /** True while the coordinator has not read the message. */
  isUnread(messageId: string): boolean
}

export type { OrchestratorPatch }

/** The slice of `WorkstreamService` the supervisor works through. */
export type SupervisedWorkstreams = {
  list(params: { archived?: boolean }): Promise<WorkstreamSummary[]>
  get(id: string): { workstream: Workstream }
  onChanged(listener: (id: string) => void): () => void
  appendActivity(id: string, entry: Workstream['activity'][number]): Promise<void>
  updateOrchestrator(id: string, patch: OrchestratorPatch): Promise<Workstream>
}

/** Where a worker's lifecycle edges reach the escalation that waits on them. */
export type EscalationWorkerLifecycle = {
  workerResolved(sessionId: string): void
  workerEnded(sessionId: string): void
}

export type OrchestratorDeath =
  | { dead: false }
  /** `ownedElsewhere`: the quit and update restart-resume flow handles this one. */
  | { dead: true; ownedElsewhere: boolean }

export type OrchestratorRuntime = {
  deathOf(sessionId: string): OrchestratorDeath
  /** The provider conversation the session ran, which a resume continues. */
  providerConversationOf(sessionId: string): string | null
  mintSessionId(agent: string): string
  /** Points the Run's coordinator at the session before it starts, so its first call finds the Run. */
  rebindCoordinator(runId: string, sessionId: string): void
  resume(args: {
    agent: string
    model: string | null
    homeWorkspaceKey: WorkspaceKey
    sessionId: string
    providerSessionId: string
  }): Promise<void>
  launchFresh(args: {
    agent: string
    model: string | null
    homeWorkspaceKey: WorkspaceKey
    sessionId: string
    prompt: string
  }): Promise<void>
}

export type WorkstreamSupervisorDeps = {
  service: SupervisedWorkstreams
  mailbox: WorkstreamSignalMailbox
  orchestrator: OrchestratorRuntime
  escalations: EscalationWorkerLifecycle
  /** The workspace a session runs in, as the workstream record keys it. */
  sessionWorkspace(
    sessionId: string
  ): Promise<{ hostId: string; workspaceKey: WorkspaceKey } | null>
  /** True when a member worker's exit was already reported to the Run, so no signal is owed. */
  workerExitReported(args: { runId: string; sessionId: string; exitedAt: number }): boolean
  /** Terminal workers of a Run and whether each waits on a person; absent when none can be observed. */
  terminalWorkersWaiting?(runId: string): Promise<TerminalWorkerWait[]>
  isShuttingDown(): boolean
  now(): number
  setTimer(run: () => void, delayMs: number): { cancel(): void }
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
 * Turns what happens around a workstream into wakes for its orchestrator and keeps the
 * orchestrator itself alive: worker and user events become `workstream_signal` mail, and a dead
 * orchestrator session is resumed, else replaced, within a restart budget.
 */
export class WorkstreamSupervisor {
  private readonly unreadByKey = new Map<string, string>()
  private readonly restarting = new Set<string>()
  private readonly seenActivity = new Map<string, string>()
  private readonly pendingExitTimers = new Set<{ cancel(): void }>()
  private stopChanges: (() => void) | null = null
  private waitingTerminals = new Set<string>()
  private waitPoll: { cancel(): void } | null = null

  constructor(private readonly deps: WorkstreamSupervisorDeps) {}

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

  /** Enqueues a wake unless an earlier one for the same `(kind, subject)` is still unread. */
  signal(workstreamId: string, signal: WorkstreamSignal): void {
    const record = this.recordOrNull(workstreamId)
    if (!record || record.archivedAt !== null) {
      return
    }
    const key = `${record.runId}|${signal.kind}|${signal.subject}`
    const earlier = this.unreadByKey.get(key)
    if (earlier !== undefined && this.deps.mailbox.isUnread(earlier)) {
      return
    }
    try {
      this.unreadByKey.set(
        key,
        this.deps.mailbox.enqueue({ runId: record.runId, workstreamId, signal })
      )
    } catch (error) {
      console.warn('[workstreams] could not wake the orchestrator', workstreamId, error)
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
    if (!this.deps.terminalWorkersWaiting || this.waitPoll) {
      return
    }
    this.waitPoll = this.deps.setTimer(() => {
      this.waitPoll = null
      void this.pollTerminalWaits()
        .catch((error: unknown) => console.warn('[workstreams] terminal wait poll failed', error))
        .finally(() => {
          if (this.stopChanges) {
            this.scheduleTerminalWaitPoll()
          }
        })
    }, TERMINAL_WAIT_POLL_MS)
  }

  /** A worker's turn moved on, so a question it was waiting on has been answered where it sits. */
  onWorkerTurnProgress(sessionId: string): void {
    this.deps.escalations.workerResolved(sessionId)
  }

  /** A session died: settle escalations on a worker, watch for an unreported exit, or restart an orchestrator. */
  async onSessionDeath(sessionId: string): Promise<void> {
    this.deps.escalations.workerEnded(sessionId)
    const exitedAt = this.deps.now()
    const orchestrated = (await this.activeRecords()).find(
      (record) => record.orchestrator.agentSessionId === sessionId
    )
    if (orchestrated) {
      const timer = this.deps.setTimer(() => {
        this.pendingExitTimers.delete(timer)
        void this.restartIfDead(orchestrated.id, sessionId)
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

  /** On app start: every active workstream whose orchestrator is already dead gets the same treatment. */
  async checkAll(): Promise<void> {
    for (const record of await this.activeRecords()) {
      const sessionId = record.orchestrator.agentSessionId
      if (sessionId && record.orchestrator.state !== 'stopped') {
        await this.restartIfDead(record.id, sessionId)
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

  private async restartIfDead(workstreamId: string, sessionId: string): Promise<void> {
    const update = this.deps.service.updateOrchestrator.bind(this.deps.service)
    if (this.deps.isShuttingDown() || this.restarting.has(workstreamId)) {
      return
    }
    const record = this.recordOrNull(workstreamId)
    if (
      !record ||
      record.archivedAt !== null ||
      record.orchestrator.agentSessionId !== sessionId ||
      record.orchestrator.state === 'stopped'
    ) {
      return
    }
    const death = this.deps.orchestrator.deathOf(sessionId)
    if (!death.dead || death.ownedElsewhere) {
      return
    }
    this.restarting.add(workstreamId)
    try {
      await this.restart(record, update)
    } catch (error) {
      console.warn('[workstreams] orchestrator restart failed', workstreamId, error)
    } finally {
      this.restarting.delete(workstreamId)
    }
  }

  private async restart(
    record: Workstream,
    update: SupervisedWorkstreams['updateOrchestrator']
  ): Promise<void> {
    const now = this.deps.now()
    const recent = record.orchestrator.restarts.filter(
      (at) => now - Date.parse(at) < ORCHESTRATOR_RESTART_WINDOW_MS
    )
    if (recent.length >= MAX_ORCHESTRATOR_RESTARTS) {
      await update(record.id, { state: 'stopped', restarts: recent })
      await this.note(
        record.id,
        'orchestrator-restarted',
        `The orchestrator stopped ${MAX_ORCHESTRATOR_RESTARTS} times in ${ORCHESTRATOR_RESTART_WINDOW_MS / 60_000} minutes, so it was left stopped`
      )
      return
    }
    const restarts = [...recent, new Date(now).toISOString()]
    const { agent, model, agentSessionId } = record.orchestrator
    const homeWorkspaceKey = record.home.workspaceKey
    await update(record.id, { state: 'restarting', restarts })

    const providerSessionId = agentSessionId
      ? this.deps.orchestrator.providerConversationOf(agentSessionId)
      : null
    let resumed: { sessionId: string; providerSessionId: string } | null = null
    if (providerSessionId) {
      const sessionId = this.deps.orchestrator.mintSessionId(agent)
      try {
        this.deps.orchestrator.rebindCoordinator(record.runId, sessionId)
        await this.deps.orchestrator.resume({
          agent,
          model,
          homeWorkspaceKey,
          sessionId,
          providerSessionId
        })
        resumed = { sessionId, providerSessionId }
      } catch (error) {
        console.warn('[workstreams] orchestrator resume failed', record.id, errorMessage(error))
      }
    }
    if (resumed) {
      await update(record.id, {
        agentSessionId: resumed.sessionId,
        providerSessionId: resumed.providerSessionId,
        state: 'running'
      })
      await this.note(record.id, 'orchestrator-restarted', 'The orchestrator was resumed')
      return
    }
    const sessionId = this.deps.orchestrator.mintSessionId(agent)
    try {
      this.deps.orchestrator.rebindCoordinator(record.runId, sessionId)
      await this.deps.orchestrator.launchFresh({
        agent,
        model,
        homeWorkspaceKey,
        sessionId,
        prompt: buildOrchestratorPreamble({
          workstreamName: record.name,
          folderPath: record.home.folderPath,
          mode: 'restart',
          workerCap: record.settings.workerCap
        })
      })
    } catch (error) {
      await update(record.id, {
        agentSessionId: sessionId,
        providerSessionId: null,
        state: 'stopped'
      })
      await this.note(
        record.id,
        'orchestrator-restarted',
        `The orchestrator could not be restarted: ${errorMessage(error)}`
      )
      return
    }
    await update(record.id, {
      agentSessionId: sessionId,
      providerSessionId: null,
      state: 'running'
    })
    await this.note(record.id, 'orchestrator-restarted', 'A fresh orchestrator took over')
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
    if (actives.some((record) => record.orchestrator.agentSessionId === sessionId)) {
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

function memberWorkspaceId(workspaceKey: string): string {
  const scope = parseWorkspaceKey(workspaceKey)
  if (scope?.type === 'folder') {
    return `folder:${scope.folderWorkspaceId}`
  }
  return scope?.type === 'worktree' ? scope.worktreeId : workspaceKey
}

/**
 * A synchronous view of which workspaces hold workers of an active workstream, for the
 * notification gates that cannot wait on the service. The orchestrator's home is not one of them.
 */
export class WorkstreamMemberIndex {
  private workspaces = new Set<string>()
  private stopChanges: (() => void) | null = null

  constructor(
    private readonly service: Pick<SupervisedWorkstreams, 'list' | 'get' | 'onChanged'>
  ) {}

  async start(): Promise<void> {
    this.stopChanges ??= this.service.onChanged(() => void this.refresh())
    await this.refresh()
  }

  stop(): void {
    this.stopChanges?.()
    this.stopChanges = null
  }

  /** Accepts a worktree id, a `worktree:` key or a `folder:` key. */
  isMemberWorkspace(workspaceId: string): boolean {
    return this.workspaces.has(memberWorkspaceId(workspaceId))
  }

  private async refresh(): Promise<void> {
    const next = new Set<string>()
    for (const summary of await this.service.list({})) {
      try {
        for (const member of this.service.get(summary.id).workstream.members) {
          next.add(memberWorkspaceId(member.workspaceKey))
        }
      } catch {
        // a workstream that vanished between the list and the read has no members to count
      }
    }
    this.workspaces = next
  }
}
