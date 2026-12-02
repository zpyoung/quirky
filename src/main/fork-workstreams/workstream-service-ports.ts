import type { WorkspaceKey } from '../../shared/folder-workspace-types'
import type {
  Member,
  Todo,
  TrackerRef,
  Workstream,
  WorkstreamRollup
} from '../../shared/fork-workstreams/workstream-types'
import type { AttachFileDestination } from './workstream-attach-file'
import type { MemberEvidenceReader } from './workstream-close'
import type { TrackerBriefDetails } from './workstream-folder'
import type { WorkstreamStore } from './workstream-store'

/** One terminal worker of a Run and whether it is waiting on a person. */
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
  createRun(args: { objective: string; coordinatorSessionId: string; workstreamId: string }): string
  launchOrchestrator(args: {
    agent: string
    model: string | null
    homeWorkspaceKey: WorkspaceKey
    sessionId: string
    prompt: string
  }): Promise<void>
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
}
