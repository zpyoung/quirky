/** Upkeep of this computer's own checkouts. Git operations are runtime methods (`git.*`). */
export type GitUpkeepApi = {
  setStatusUpstreamRefWatch: (args: {
    worktreeId: string
    worktreePath: string
    executionHostId: string
    connectionId?: string
    branch?: string
    upstreamName?: string
  }) => Promise<void>
  findHugeFoldersToIgnore: (args: { worktreePath: string }) => Promise<string[]>
  appendGitignore: (args: { worktreePath: string; folderName: string }) => Promise<boolean>
}
