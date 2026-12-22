// Its own import-free module: store slices read it while the store is still being built.

// Why one source per workspace: frames and the mirror writing the same tree would fight.
const frameDrawnWorktreeIdsByEnvironment = new Map<string, ReadonlySet<string>>()

/**
 * The workspaces of `environmentId` that a server's layout frames draw; replaces the previous set.
 * A workspace leaving the set keeps its frame tree until `resyncMirroredServerWorkspace` replaces it.
 */
export function setFrameDrawnServerWorkspaces(
  environmentId: string,
  worktreeIds: ReadonlySet<string>
): void {
  if (worktreeIds.size === 0) {
    frameDrawnWorktreeIdsByEnvironment.delete(environmentId)
    return
  }
  frameDrawnWorktreeIdsByEnvironment.set(environmentId, new Set(worktreeIds))
}

export function frameDrawnServerWorkspaces(environmentId: string): ReadonlySet<string> | undefined {
  return frameDrawnWorktreeIdsByEnvironment.get(environmentId)
}

export function isFrameDrawnServerWorkspace(environmentId: string, worktreeId: string): boolean {
  return frameDrawnWorktreeIdsByEnvironment.get(environmentId)?.has(worktreeId) ?? false
}

export function resetFrameDrawnServerWorkspacesForTests(): void {
  frameDrawnWorktreeIdsByEnvironment.clear()
}
