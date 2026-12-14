import type { WorkspaceKey } from '../../../shared/folder-workspace-types'

/**
 * Port the orchestration runtime and the public gate call into workstreams without importing it.
 * The workstream feature installs the real implementation at startup.
 */
export type WorkstreamWorkerHooks = {
  workstreamForRun(runId: string): { workstreamId: string; workerCap: number } | null
  /** The workstream a verified session runs, and which of its two agents the session is. */
  workstreamForOrchestratorSession(agentSessionId: string): {
    workstreamId: string
    role?: 'orchestrator' | 'liaison'
  } | null
  allocateBranch(workstreamId: string, repo: { hostId: string; repoId: string }): Promise<string>
  registerOwnedMember(
    workstreamId: string,
    member: { hostId: string; workspaceKey: WorkspaceKey; branch: string | null }
  ): Promise<void>
  /** Home, member, or a worktree checked out on the workstream's branch base or one of its `-N` siblings. */
  isInsideWorkstream(
    workstreamId: string,
    target: { hostId: string; worktreeId: string; branch?: string }
  ): boolean
  /** Whether the user lets the orchestrator start workers in this worktree, of one of its repos, unasked. */
  approvesWorkerStartWithoutAsking(
    workstreamId: string,
    target: { hostId: string; worktreeId: string }
  ): boolean
  /** The base a workflow approved for workers in this repo; null leaves a worker's own base alone. */
  workerBaseFor?(workstreamId: string, repoId: string): string | null
  /** The user answered an approval the orchestrator stopped waiting on; a re-run now goes straight through. */
  onLateApproval?(workstreamId: string, input: { summary: string; approved: boolean }): void
  /** Whether the Run belongs to a workstream's liaison, which may never start workers. */
  isLiaisonRun?(runId: string): boolean
  /** A client, meaning the person, sent a message into a chat; agent-to-agent sends never arrive here. */
  onClientChatSend?(input: { sessionId: string; text: string }): void
}

const noopWorkstreamWorkerHooks: WorkstreamWorkerHooks = {
  workstreamForRun: () => null,
  workstreamForOrchestratorSession: () => null,
  allocateBranch: () =>
    Promise.reject(new Error('allocateBranch called with no workstream hooks installed')),
  registerOwnedMember: () => Promise.resolve(),
  isInsideWorkstream: () => true,
  approvesWorkerStartWithoutAsking: () => false,
  onLateApproval: () => undefined,
  isLiaisonRun: () => false,
  onClientChatSend: () => undefined
}

let installedHooks: WorkstreamWorkerHooks = noopWorkstreamWorkerHooks

export function setWorkstreamWorkerHooks(hooks: WorkstreamWorkerHooks): void {
  installedHooks = hooks
}

export function getWorkstreamWorkerHooks(): WorkstreamWorkerHooks {
  return installedHooks
}
