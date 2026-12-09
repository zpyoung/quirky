import type { WorkspaceKey } from '../../shared/folder-workspace-types'
import type {
  LiaisonEnvelope,
  LiaisonSignal,
  LiaisonSignalKind
} from '../../shared/fork-workstreams/workstream-decision-types'
import type { PipelineSignalKind } from '../../shared/fork-workstreams/workstream-pipeline-types'
import type {
  Member,
  Todo,
  TrackerRef,
  Workstream,
  WorkstreamRollup,
  WorkstreamSummary
} from '../../shared/fork-workstreams/workstream-types'
import type { AttachFileDestination } from './workstream-attach-file'
import type { MemberEvidenceReader } from './workstream-close'
import type { TrackerBriefDetails } from './workstream-folder'
import type { LiaisonPatch, OrchestratorPatch } from './workstream-service'
import type { WorkstreamStore } from './workstream-store'

/** Which of a workstream's two agent sessions a launch is for. */
export type WorkstreamAgentRole = 'orchestrator' | 'liaison'

/** One terminal worker of a Run and whether it is waiting on a person. */
/** A worker on the workstream's Run that has neither reported done nor sent a heartbeat lately. */
export type QuietWorker = {
  dispatchId: string
  /** The worker's handle, for the orchestrator to look it up; null when the row has none. */
  handle: string | null
  /** How long it has been quiet at least, in the heartbeat intervals it was briefed with. */
  quietMinutes: number
}

export type TerminalWorkerWait = {
  dispatchId: string
  /** The workspace the worker sits in, as the workstream record keys it; null when unknown. */
  workspaceKey: WorkspaceKey | null
  waiting: boolean
}

/**
 * Everything the service needs from the surrounding runtime. Each one is a narrow seam so the
 * record rules can be exercised without a runtime, and so the wiring that supplies them lives in
 * one place (`registration.ts`).
 */
export type WorkstreamPorts = {
  workspaceDir(): string
  /** The configured branch prefix (the part before `/`), or null when none applies. */
  branchPrefix(folderPath: string): Promise<string | null>
  /** Ticket text for the brief; null when the ticket does not exist. */
  fetchTracker(tracker: TrackerRef): Promise<TrackerBriefDetails | null>
  /** The one project group homes live in, found by `parentPath` and created only when absent. */
  ensureProjectGroup(parentPath: string): Promise<string>
  createFolderWorkspace(args: {
    projectGroupId: string
    name: string
    folderPath: string
  }): Promise<{ id: string }>
  removeFolderWorkspace(id: string): Promise<void>
  mintOrchestratorSessionId(agent: string): string
  /** A Run with no `workstreamId` is the liaison's own; the workstream's Run always names its workstream. */
  createRun(args: {
    objective: string
    coordinatorSessionId: string
    workstreamId?: string
  }): string
  /** Launches the orchestrator, or with `role: 'liaison'` the liaison, as a chat in the home folder. */
  launchOrchestrator(args: {
    agent: string
    model: string | null
    homeWorkspaceKey: WorkspaceKey
    sessionId: string
    prompt: string
    role?: WorkstreamAgentRole
  }): Promise<void>
  /** Closes an orchestrator or liaison chat session. */
  stopOrchestrator(agentSessionId: string): Promise<void>
  /**
   * Stops the live worker dispatches of the Run and returns how many were stopped; with
   * `workspaceKeys`, only the workers sitting in those workspaces.
   */
  releaseWorkers?(runId: string, workspaceKeys?: readonly string[]): Promise<number>
  /** Removes the member's worktree with force; the caller has already decided data loss is fine. */
  removeMember(member: Member): Promise<void>
  /** `'unverified'` when the member's host could not be asked, so a transient outage never drops it. */
  memberExists(member: Member): Promise<boolean | 'unverified'>
  /** The origin-based identity that lets `-N` branch suffixes span hosts. */
  repoIdentity(repo: { hostId: string; repoId: string }): Promise<string>
  sessionWorkspace(
    sessionId: string
  ): Promise<{ hostId: string; workspaceKey: WorkspaceKey } | null>
  attachDestination(member: Member): Promise<AttachFileDestination>
  readMemberEvidence: MemberEvidenceReader
  liveWorkerCount(runId: string): number
  /** Dispatches of the Run whose terminal worker is parked on a prompt that needs a human. */
  terminalWorkersWaiting?(runId: string): Promise<TerminalWorkerWait[]>
  /** Dispatched workers on the Run that missed `missedHeartbeats` of the heartbeats they were briefed to send. */
  quietWorkers?(runId: string, missedHeartbeats: number): QuietWorker[]
  /** Minutes between the heartbeats dispatched workers are told to send, or null when they are off. */
  heartbeatIntervalMinutes?(): number | null
  rollup?(workstream: Workstream): WorkstreamRollup
}

export type WorkstreamServiceOptions = {
  store: WorkstreamStore
  ports: WorkstreamPorts
  hostId?: string
  now?: () => Date
  /** A user edited a todo (`null` for a reorder); the supervisor turns it into a wake. */
  onUserTodoChange?: (workstreamId: string, todo: Todo | null) => void
  onMilestone?: (workstream: Workstream, text: string) => void
  /** Wakes the orchestrator or the liaison of a workstream. */
  onSignal?: WorkstreamSignalSender
}

export type WorkstreamSignalSender = (
  workstreamId: string,
  signal: WorkstreamSignal | LiaisonSignal,
  target: 'orchestrator' | 'liaison'
) => void

export type WorkstreamSignalKind =
  | 'worker-needs-input'
  | 'worker-stopped'
  | 'todo-changed'
  | 'escalation-settled'
  | 'member-changed'
  | 'approval-answered'
  | 'settings-changed'
  | 'worker-quiet'
  | LiaisonSignalKind
  | PipelineSignalKind

/** Which of a workstream's two agents a wake is for. */
export type WorkstreamSignalTarget = 'orchestrator' | 'liaison'

/** What a wake tells the orchestrator or the liaison: ids and one line, never a transcript. */
export type WorkstreamSignal = {
  kind: WorkstreamSignalKind
  /** What the signal is about, so a repeat of the same news can collapse into the unread one. */
  subject: string
  summary: string
  /** Who settled an escalation or a decision. */
  by?: 'user' | 'worker' | 'liaison'
  answer?: { optionId?: string; text?: string }
  /** The full text of a liaison message, which the one-line summary only points at. */
  envelope?: LiaisonEnvelope
}

/** The durable mailbox of the orchestrator and of the liaison, where a wake lands and is later read. */
export type WorkstreamSignalMailbox = {
  /** Writes the wake to the Run's coordinator and returns the message id. */
  enqueue(args: { runId: string; workstreamId: string; signal: WorkstreamSignal }): string
  /** True while the coordinator has not read the message. */
  isUnread(messageId: string): boolean
}

/** The slice of `WorkstreamService` the supervisor works through. */
export type SupervisedWorkstreams = {
  list(params: { archived?: boolean }): Promise<WorkstreamSummary[]>
  get(id: string): { workstream: Workstream }
  onChanged(listener: (id: string) => void): () => void
  appendActivity(id: string, entry: Workstream['activity'][number]): Promise<void>
  updateOrchestrator(id: string, patch: OrchestratorPatch): Promise<Workstream>
  updateLiaison(id: string, patch: LiaisonPatch): Promise<Workstream>
  noteWorktreeRemoved(
    worktreeId: string,
    hostId?: string,
    options?: { changesUnknown?: boolean }
  ): Promise<void>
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
    role?: WorkstreamAgentRole
  }): Promise<void>
  launchFresh(args: {
    agent: string
    model: string | null
    homeWorkspaceKey: WorkspaceKey
    sessionId: string
    prompt: string
    role?: WorkstreamAgentRole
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
  /** Dispatched workers on the Run that missed `missedHeartbeats` of the heartbeats they were briefed to send. */
  quietWorkers?(runId: string, missedHeartbeats: number): QuietWorker[]
  /** Minutes between the heartbeats dispatched workers are told to send, or null when they are off. */
  heartbeatIntervalMinutes?(): number | null
  /** Whether a member's workspace is still on its host; `'unverified'` when the host could not say. */
  memberExists?(member: Member): Promise<boolean | 'unverified'>
  isShuttingDown(): boolean
  now(): number
  setTimer(run: () => void, delayMs: number): { cancel(): void }
}

export type { LiaisonPatch, OrchestratorPatch }
