import { ORCHESTRATION_HEARTBEAT_INTERVAL_MINUTES } from '../../shared/orchestration-heartbeat'
import type { WorkspaceKey } from '../../shared/folder-workspace-types'
import type { LiaisonSignal } from '../../shared/fork-workstreams/workstream-decision-types'
import type { PipelineSignalKind } from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Todo, Workstream } from '../../shared/fork-workstreams/workstream-types'
import {
  AgentRestart,
  MAX_ORCHESTRATOR_RESTARTS,
  ORCHESTRATOR_RESTART_WINDOW_MS,
  agentOf
} from './workstream-agent-restart'
import { LIAISON_PIPELINE_SIGNAL_KINDS } from './pipeline-stage-helpers'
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

/** The kinds #768 already sends plus pipeline signals (except stage-rewake), which collapse into an unread wake with the same subject. */
const DEDUPED_PIPELINE_SIGNAL_KINDS: Record<Exclude<PipelineSignalKind, 'stage-rewake'>, true> = {
  'pipeline-applied': true,
  'pipeline-switched': true,
  'pipeline-complete': true,
  'pipeline-stopped': true,
  'stage-opened': true,
  'stage-skipped': true,
  'stage-passed': true,
  'stage-session-launched': true,
  'stage-session-launch-failed': true,
  'stage-round-finished': true,
  'stage-rounds-ended': true,
  'stage-gate-passed': true,
  'stage-gate-failed': true,
  'stage-decision-settled': true,
  'stage-decision-reopened': true,
  'stage-session-idle': true,
  'stage-session-no-progress': true,
  'stage-session-over-budget': true,
  'stage-session-ended-early': true,
  'stage-question-unanswered': true,
  'stage-orchestrator-unresponsive': true
}

const DEDUPED_SIGNAL_KINDS: Partial<Record<WorkstreamSignalKind, true>> = {
  'worker-needs-input': true,
  'worker-stopped': true,
  'todo-changed': true,
  'escalation-settled': true,
  'member-changed': true,
  'worker-quiet': true,
  ...DEDUPED_PIPELINE_SIGNAL_KINDS
}

const LIAISON_ALLOWED_SIGNAL_KINDS: Record<string, true> = {
  'decision-requested': true,
  'decision-answered': true,
  'decision-corrected': true,
  'liaison-directive': true,
  'orchestrator-report': true,
  'user-messaged-orchestrator': true,
  'rule-changed': true,
  'liaison-changed': true,
  ...LIAISON_PIPELINE_SIGNAL_KINDS
}

export type SupervisorPipelineMonitor = {
  onWorkerNeedsInput(sessionId: string): void
  onTurnProgress(sessionId: string): void
  onSessionEnded(sessionId: string): Promise<void> | void
}

/** What the supervisor needs beyond the shared ports. */
export type SupervisorDeps = WorkstreamSupervisorDeps & {
  /** Whether the structured session record exists; null while the session store is not open. */
  sessionRecordExists?(sessionId: string): boolean | null
  /** Starts the liaison of a workstream that is enabled but never got a seat; the setting is never changed, and nothing starts if the record no longer asks for one. */
  launchMissingLiaison?(workstreamId: string): Promise<void>
  pipelineMonitor?: SupervisorPipelineMonitor
}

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

export { MAX_ORCHESTRATOR_RESTARTS, ORCHESTRATOR_RESTART_WINDOW_MS }
export const WORKER_EXIT_GRACE_MS = 5_000
/** Three missed heartbeats: past a slow turn, and soon enough to catch a stuck worker. */
const WORKER_QUIET_MISSED_HEARTBEATS = 3
export const TERMINAL_WAIT_POLL_MS = 15_000
/** Lets a deliberate close finish archiving before its exit reads as a death. */
export const ORCHESTRATOR_DEATH_SETTLE_MS = 2_000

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
  private quietDispatches = new Set<string>()
  private waitPoll: { cancel(): void } | null = null
  private readonly remoteReconciler: RemoteMemberReconciler | null
  private readonly agentRestart: AgentRestart
  private pipelineMonitor: SupervisorPipelineMonitor | null = null

  constructor(private readonly deps: SupervisorDeps) {
    this.agentRestart = new AgentRestart(deps)
    this.pipelineMonitor = deps.pipelineMonitor ?? null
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

  setPipelineMonitor(monitor: SupervisorPipelineMonitor | null): void {
    this.pipelineMonitor = monitor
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
    if (target === 'liaison' && !Object.hasOwn(LIAISON_ALLOWED_SIGNAL_KINDS, signal.kind)) {
      return
    }
    const runId = target === 'liaison' ? this.liaisonRunId(record) : record.runId
    if (!runId) {
      return
    }
    const deduped = Object.hasOwn(DEDUPED_SIGNAL_KINDS, signal.kind)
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

  /** A disabled or stopped liaison has no one to read the wake, and a delivery would start it outside its restart guard. */
  private liaisonRunId(record: Workstream): string | undefined {
    const { liaison } = record
    return record.settings.liaisonEnabled === true && liaison && liaison.state !== 'stopped'
      ? liaison.runId
      : undefined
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
    this.pipelineMonitor?.onWorkerNeedsInput(sessionId)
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

  /**
   * A worker that has not reported done and has gone quiet wakes the orchestrator once per quiet
   * spell, whatever it is waiting on: an unanswered question to the orchestrator included.
   */
  async pollQuietWorkers(): Promise<void> {
    const observe = this.deps.quietWorkers
    if (!observe) {
      return
    }
    const heartbeatMinutes = this.deps.heartbeatIntervalMinutes
      ? this.deps.heartbeatIntervalMinutes()
      : ORCHESTRATION_HEARTBEAT_INTERVAL_MINUTES
    // Workers told not to send heartbeats always look quiet, so the alert would only cry wolf.
    if (heartbeatMinutes === null) {
      return
    }
    const quietMinutes = heartbeatMinutes * WORKER_QUIET_MISSED_HEARTBEATS
    const sinceIso = new Date(this.deps.now() - quietMinutes * 60_000).toISOString()
    const stillQuiet = new Set<string>()
    for (const record of await this.activeRecords()) {
      let quiet: ReturnType<typeof observe>
      try {
        quiet = observe(record.runId, sinceIso)
      } catch (error) {
        console.warn('[workstreams] could not observe quiet workers', record.id, error)
        continue
      }
      for (const worker of quiet) {
        const key = `${record.id}|${worker.dispatchId}`
        stillQuiet.add(key)
        if (!this.quietDispatches.has(key)) {
          const who = worker.handle ? `Worker ${worker.handle}` : 'A worker'
          this.signal(record.id, {
            kind: 'worker-quiet',
            subject: worker.dispatchId,
            summary: `${who} (dispatch ${worker.dispatchId}) has sent no heartbeat or worker_done in ${quietMinutes} minutes. Check whether it is stuck or waiting on you.`
          })
        }
      }
    }
    this.quietDispatches = stillQuiet
  }

  private scheduleTerminalWaitPoll(): void {
    if (
      (!this.deps.terminalWorkersWaiting && !this.deps.memberExists && !this.deps.quietWorkers) ||
      this.waitPoll
    ) {
      return
    }
    this.waitPoll = this.deps.setTimer(() => {
      this.waitPoll = null
      void this.pollTerminalWaits()
        .catch((error: unknown) => console.warn('[workstreams] terminal wait poll failed', error))
        .then(() => this.pollQuietWorkers())
        .catch((error: unknown) => console.warn('[workstreams] quiet worker poll failed', error))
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
    this.pipelineMonitor?.onTurnProgress(sessionId)
    this.deps.escalations.workerResolved(sessionId)
  }

  /** A session died: settle escalations on a worker, watch for an unreported exit, or restart an orchestrator or liaison. */
  async onSessionDeath(sessionId: string): Promise<void> {
    this.deps.escalations.workerEnded(sessionId)
    if (this.pipelineMonitor) {
      void Promise.resolve(this.pipelineMonitor.onSessionEnded(sessionId)).catch(
        (error: unknown) => {
          console.warn('[workstreams] pipeline monitor session end failed', sessionId, error)
        }
      )
    }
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
        const sessionNeverCreated = this.deps.sessionRecordExists?.(liaisonSessionId) === false
        await this.restartIfDead(record.id, liaisonSessionId, 'liaison', sessionNeverCreated)
      } else if (record.settings.liaisonEnabled === true && !record.liaison) {
        await this.launchMissingLiaison(record.id)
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

  private async launchMissingLiaison(workstreamId: string): Promise<void> {
    try {
      await this.deps.launchMissingLiaison?.(workstreamId)
    } catch (error) {
      console.warn('[workstreams] could not start the liaison', workstreamId, error)
    }
  }

  /** `interruptedLaunch`: the session was persisted, as starting or restarting, but never created, so no death evidence will ever exist. */
  private async restartIfDead(
    workstreamId: string,
    sessionId: string,
    role: WorkstreamAgentRole,
    interruptedLaunch = false
  ): Promise<void> {
    const restartKey = `${role}|${workstreamId}`
    if (this.deps.isShuttingDown() || this.restarting.has(restartKey)) {
      return
    }
    const record = this.recordOrNull(workstreamId)
    const current = record ? agentOf(record, role) : null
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
    if (!interruptedLaunch) {
      const death = this.deps.orchestrator.deathOf(sessionId)
      if (!death.dead || death.ownedElsewhere) {
        return
      }
    }
    this.restarting.add(restartKey)
    try {
      await this.agentRestart.run(record, role)
    } catch (error) {
      console.warn(`[workstreams] ${role} restart failed`, workstreamId, error)
    } finally {
      this.restarting.delete(restartKey)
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
