import type { WorkspaceKey } from '../../../shared/folder-workspace-types'

/**
 * Port the orchestration runtime and the public gate call into workstreams without importing it.
 * The workstream feature installs the real implementation at startup.
 */
export type WorkstreamWorkerHooks = {
  workstreamForRun(runId: string): { workstreamId: string; workerCap: number } | null
  workstreamForOrchestratorSession(agentSessionId: string): { workstreamId: string } | null
  allocateBranch(workstreamId: string, repo: { hostId: string; repoId: string }): Promise<string>
  registerOwnedMember(
    workstreamId: string,
    member: { hostId: string; workspaceKey: WorkspaceKey; branch: string | null }
  ): Promise<void>
  isMemberOrHome(workstreamId: string, target: { hostId: string; worktreeId: string }): boolean
}

const noopWorkstreamWorkerHooks: WorkstreamWorkerHooks = {
  workstreamForRun: () => null,
  workstreamForOrchestratorSession: () => null,
  allocateBranch: () =>
    Promise.reject(new Error('allocateBranch called with no workstream hooks installed')),
  registerOwnedMember: () => Promise.resolve(),
  isMemberOrHome: () => true
}

let installedHooks: WorkstreamWorkerHooks = noopWorkstreamWorkerHooks

export function setWorkstreamWorkerHooks(hooks: WorkstreamWorkerHooks): void {
  installedHooks = hooks
}

export function getWorkstreamWorkerHooks(): WorkstreamWorkerHooks {
  return installedHooks
}
