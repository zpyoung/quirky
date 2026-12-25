export type WorkspaceInspectResult = {
  exists: boolean
  kind: 'git' | 'folder' | 'missing'
  reachable: boolean
  branch: string | null
  headOid: string | null
  dirty: boolean | null
  dirtyPaths: string[]
  unpushedCommits: number | null
  merged: boolean | null
  activeSessions: number
}

export type WorkspaceDiscardRefusal = {
  status: 'refused'
  code:
    | 'not_found'
    | 'not_owned'
    | 'changed'
    | 'active_sessions'
    | 'shared'
    | 'too_large'
    | 'unreadable'
    | 'removal_failed'
  reason: string
}

export type WorkspaceDiscardPreview = {
  status: 'ready'
  headOid: string
  /** Covers the commit, the index, and the contents of changed and untracked files. */
  changeDigest: string
  changedFiles: number
  /** Not in the digest. An ignored folder counts once. */
  ignoredFiles: number
}

export type WorkspacesContext = {
  createWorktree(input: {
    operationId: string
    projectKey: string
    repoId: string
    branch: string
    baseRef?: string
    hostId?: string
  }): Promise<
    | { status: 'created'; workspaceId: string; hostId: string; branch: string; path: string }
    | { status: 'refused'; code: string; reason: string }
  >
  removeWorktree(input: {
    operationId: string
    projectKey: string
    workspaceId: string
    hostId?: string
    expectedHeadOid?: string
  }): Promise<{ status: 'removed' } | { status: 'refused'; code: string; reason: string }>
  /**
   * Requires `workspaces.discard@1`. Like `createWorktree`, but with only the files Git checks out:
   * no linked, shared or copied files, no setup script and no first terminal.
   */
  createBareWorktree(input: {
    operationId: string
    projectKey: string
    repoId: string
    branch: string
    baseRef?: string
    hostId?: string
  }): Promise<
    | { status: 'created'; workspaceId: string; hostId: string; branch: string; path: string }
    | { status: 'refused'; code: string; reason: string }
  >
  /** Requires `workspaces.discard@1`. Reads what discarding a worktree this plugin made would lose. */
  discardPreview(input: {
    projectKey: string
    workspaceId: string
  }): Promise<WorkspaceDiscardPreview | WorkspaceDiscardRefusal>
  /**
   * Requires `workspaces.discard@1`. Permanently removes a worktree this plugin made, with its
   * uncommitted changes. Save the patch first: Quirky keeps no copy. `branchKept` names the branch
   * when it stays.
   */
  discardWorktree(input: {
    operationId: string
    projectKey: string
    workspaceId: string
    /** `headOid` and `changeDigest` from the preview taken when you saved the patch. */
    expectedHeadOid: string
    expectedChangeDigest: string
    /** Also delete the branch the worktree was made with, though it isn't merged. */
    deleteBranch: boolean
  }): Promise<{ status: 'discarded'; branchKept: string | null } | WorkspaceDiscardRefusal>
  createFolder(input: {
    operationId: string
    projectKey: string
    name: string
    seedFiles?: { relativePath: string; content: string }[]
  }): Promise<
    | {
        status: 'created'
        workspaceId: string
        hostId: string
        path: string
        createdFiles: string[]
      }
    | { status: 'refused'; code: string; reason: string }
  >
  deleteFolder(input: {
    operationId: string
    projectKey: string
    workspaceId: string
  }): Promise<{ status: 'deleted' } | { status: 'refused'; code: string; reason: string }>
  inspect(input: {
    projectKey: string
    workspaceId: string
    hostId?: string
  }): Promise<WorkspaceInspectResult>
  readFile(input: {
    projectKey: string
    workspaceId: string
    relativePath: string
  }): Promise<{ found: true; content: string; sha256: string } | { found: false }>
  writeFile(input: {
    operationId: string
    projectKey: string
    workspaceId: string
    relativePath: string
    content: string
    expectedSha256?: string | null
  }): Promise<
    { status: 'written'; sha256: string } | { status: 'conflict'; currentSha256: string | null }
  >
  copyFile(input: {
    operationId: string
    projectKey: string
    fromWorkspaceId: string
    fromRelativePath: string
    toWorkspaceId: string
    toRelativePath: string
  }): Promise<
    | { status: 'copied'; bytes: number; sha256: string }
    | { status: 'refused'; code: string; reason: string }
  >
}
