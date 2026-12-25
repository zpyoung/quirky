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

export type ExecutionLeaseSnapshot = {
  leaseId: string
  projectKey: string
  active: boolean
  allowedWorkspaceIds: string[]
  maxConcurrentWorkers: number
  activeWorkers: number
  allowExpansion: boolean
  expiresAt: number
}

export type OwnerApprovalResolution = {
  cursor: string
  approvalId: string
  correlationId: string
  projectKey: string
  state: 'answered' | 'withdrawn' | 'expired'
  optionId: string | null
  text: string | null
  actor: string | null
  resolvedAt: number
}

/** Which bytes were read, stable after the handle that read them is gone. */
export type SourceIdentity = {
  hostId: string
  projectKey: string
  workspaceId: string
  kind: 'git' | 'folder'
  tree: 'working' | 'head' | 'base'
  headCommit: string | null
  baseCommit: string | null
  /** SHA-256 over every captured path, content digest and unsaved buffer version. */
  manifestDigest: string
}

/** Counts only. A plugin learns how much was left out and why, never which files. */
export type SourceCoverage = {
  state: 'complete' | 'incomplete'
  files: number
  bytes: number
  omitted: Record<
    | 'secret'
    | 'generated'
    | 'binary'
    | 'oversized'
    | 'link'
    | 'unsupported'
    | 'unavailable'
    | 'changed'
    | 'unreadable'
    | 'limit',
    number
  >
}

/** Safe to store: it names one passage and can check it later, but never opens a file. */
export type SourceCitation = {
  source: SourceIdentity
  coverage: SourceCoverage['state']
  anchor: { relativePath: string; startLine: number; endLine: number; contentDigest: string }
}

export type SourceManifestEntry = {
  relativePath: string
  contentDigest: string
  bytes: number
  lines: number
  origin: 'committed' | 'working' | 'overlay'
  overlayVersion?: string
}

export type SourceSnapshotOpenRequest = {
  operationId: string
  projectKey: string
  workspaceId: string
  hostId?: string
  /** Defaults to `working`. `base` reads where HEAD left `base`. */
  tree?: 'working' | 'head' | 'base'
  base?: string
  select?:
    | { kind: 'tree'; within?: string }
    | { kind: 'files'; files: { relativePath: string; contentDigest?: string }[] }
  overlays?: { relativePath: string; version: string; content: string }[]
  ttlSeconds?: number
}

export type SourceSnapshotOpenResult =
  | {
      status: 'open'
      handle: string
      expiresAt: number
      source: SourceIdentity
      coverage: SourceCoverage
      openMs: number
    }
  | { status: 'cancelled' }
  | {
      status: 'unavailable'
      reason:
        | 'not_found'
        | 'wrong_host'
        | 'peer_unsupported'
        | 'git_unreadable'
        | 'no_revisions'
        | 'base_unavailable'
        | 'too_many_handles'
        | 'operation_in_use'
        | 'timed_out'
        | 'unreadable'
    }

export type SourceSnapshotReadResult =
  | {
      status: 'ok'
      text: string
      cursor: string | null
      citation: SourceCitation
      expiresAt: number
    }
  | { status: 'stale' }
  | { status: 'cancelled' }
  | {
      status: 'unavailable'
      reason: 'handle_unavailable' | 'not_in_snapshot' | 'range_unavailable' | 'busy' | 'unreadable'
    }

export type SourceSnapshotsContext = {
  open(input: SourceSnapshotOpenRequest): Promise<SourceSnapshotOpenResult>
  list(input: { projectKey: string; handle: string; cursor?: string; limit?: number }): Promise<
    | {
        status: 'ok'
        items: SourceManifestEntry[]
        cursor: string | null
        source: SourceIdentity
        coverage: SourceCoverage
        expiresAt: number
      }
    | { status: 'unavailable'; reason: 'handle_unavailable' }
  >
  read(
    input: { projectKey: string; handle: string; relativePath: string } & (
      | { startLine?: number; endLine?: number }
      | { cursor: string }
    )
  ): Promise<SourceSnapshotReadResult>
  /** Pass the operation ID to cancel an open whose handle never arrived. */
  close(input: { projectKey: string } & ({ handle: string } | { operationId: string })): Promise<{
    closed: boolean
    usage: {
      openMs: number
      reads: number
      bytesRead: number
      staleReads: number
      cancelledReads: number
    } | null
  }>
}

export type LanguageOverlay = { relativePath: string; version: string; content: string }

/** The SHA-256 of a file's bytes, with the version of the unsaved buffer that holds them, if any. */
export type LanguageDocument = {
  relativePath: string
  contentDigest: string
  overlayVersion?: string
}

/** Lines and columns count from 1. A column counts UTF-16 units, as editors do. */
export type LanguageRange = {
  startLine: number
  startColumn: number
  endLine: number
  endColumn: number
}

export type LanguageNavigationOpenRequest = {
  operationId: string
  projectKey: string
  workspaceId: string
  hostId?: string
  /** `typescript` and `javascript` share a server. Other names answer `unsupported_language`. */
  language: string
  /** A project file such as `packages/app/tsconfig.json`. Defaults to the one at the root. */
  configuration?: string
  /** Only `working` can be answered. A commit is refused, never read from the working files. */
  tree?: 'working' | 'head' | 'base'
  overlays?: LanguageOverlay[]
  ttlSeconds?: number
}

export type LanguageNavigationOpenResult =
  | {
      status: 'open'
      lease: string
      revision: number
      expiresAt: number
      workspace: {
        hostId: string
        projectKey: string
        workspaceId: string
        kind: 'git' | 'folder'
      }
    }
  | { status: 'cancelled' }
  | {
      status: 'unavailable'
      reason:
        | 'not_found'
        | 'wrong_host'
        | 'peer_unsupported'
        | 'unsupported_language'
        | 'historical_unsupported'
        | 'server_missing'
        | 'too_many_leases'
        | 'operation_in_use'
    }

export type LanguageNavigationQuery = {
  operationId: string
  projectKey: string
  lease: string
  document: LanguageDocument
  limit?: number
} & (
  | {
      kind: 'definition' | 'references' | 'implementations'
      position: { line: number; column: number }
    }
  | { kind: 'diagnostics' }
)

export type LanguageLocation =
  | ({
      origin: 'source'
      range: LanguageRange
      name?: string
      symbolKind?: string
      definition?: boolean
    } & LanguageDocument)
  | { origin: 'dependency'; package: string; name?: string }
  | { origin: 'standard_library'; name?: string }

export type LanguageDiagnostic = {
  severity: 'error' | 'warning' | 'suggestion' | 'message'
  code: number
  message: string
  range: LanguageRange
}

/** Why an answer may miss something. */
export type LanguagePartialReason =
  | 'unresolved_imports'
  | 'configuration_errors'
  | 'outside_configuration'
  | 'overlay_omitted'
  | 'unreadable_source'
  | 'file_limit'
  | 'result_limit'

export type LanguageNavigationQueryResult =
  | {
      status: 'ok'
      kind: LanguageNavigationQuery['kind']
      revision: number
      /** Changes whenever any file, buffer or setting behind the answer does. */
      generation: string
      configuration: string | null
      document: LanguageDocument
      locations: LanguageLocation[]
      diagnostics: LanguageDiagnostic[]
      omitted: number
      partial: LanguagePartialReason[]
    }
  | { status: 'stale' }
  | { status: 'cancelled' }
  | {
      status: 'unavailable'
      reason:
        | 'lease_unavailable'
        | 'document_unavailable'
        | 'position_unavailable'
        | 'configuration_unavailable'
        | 'unsupported_language'
        | 'operation_in_use'
        | 'busy'
        | 'timed_out'
        | 'server_missing'
        | 'server_failed'
        | 'unreadable'
    }

export type LanguageNavigationContext = {
  open(input: LanguageNavigationOpenRequest): Promise<LanguageNavigationOpenResult>
  /** Each query extends the lease by its full time. */
  query(input: LanguageNavigationQuery): Promise<LanguageNavigationQueryResult>
  /** Replaces every unsaved buffer. Queries still running answer `stale`. */
  update(input: {
    projectKey: string
    lease: string
    overlays: LanguageOverlay[]
  }): Promise<
    | { status: 'updated'; revision: number; expiresAt: number }
    | { status: 'unavailable'; reason: 'lease_unavailable' }
  >
  cancel(input: {
    projectKey: string
    lease: string
    operationId: string
  }): Promise<{ cancelled: boolean }>
  /** Pass the operation ID to cancel an open whose lease never arrived. */
  close(input: { projectKey: string } & ({ lease: string } | { operationId: string })): Promise<{
    closed: boolean
    usage: { answers: number; staleAnswers: number; cancelledQueries: number } | null
  }>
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

export type SessionsContext = {
  launch(input: {
    operationId: string
    projectKey: string
    workspaceId: string
    hostId?: string
    agent: string
    model?: string | null
    effort?: string | null
    title?: string
    systemPrompt?: string
    prompt?: string
    continueSessionId?: string | null
    interactive?: boolean
    leaseId?: string
  }): Promise<
    | {
        status: 'started'
        sessionId: string
        surface: 'chat' | 'terminal'
        agent: string
        model: string | null
        startedAt: string
        /** Set when the agent runs but never received its prompt. */
        promptDelivered?: false
      }
    | { status: 'refused'; code: string; reason: string }
  >
  stop(input: {
    operationId: string
    projectKey: string
    sessionId: string
  }): Promise<{ status: 'stopped' | 'not_found' }>
  inspect(input: { projectKey: string; sessionId: string }): Promise<{
    found: boolean
    state: 'active' | 'idle' | 'waiting' | 'ended' | 'missing'
    workspaceId: string | null
    hostId: string | null
    waitingReason: string | null
  }>
  setTitle(input: { projectKey: string; sessionId: string; title: string }): Promise<{ ok: true }>
  /** Agents this host can start in the project. Requires sessions.directory@1. */
  agents(input: { projectKey: string; workspaceId?: string }): Promise<{
    agents: { id: string; label: string; isDefault: boolean }[]
  }>
  /** Every open agent session in the project, whoever started it. Requires sessions.directory@1. */
  list(input: { projectKey: string }): Promise<{
    sessions: {
      sessionId: string
      workspaceId: string
      workspaceName: string
      agent: string | null
      title: string
      state: 'active' | 'idle' | 'waiting'
      unavailable: string | null
    }[]
  }>
  /** Sends one prompt to an open session. Requires sessions.directory@1. */
  send(input: {
    operationId: string
    projectKey: string
    sessionId: string
    prompt: string
  }): Promise<{ status: 'sent' } | { status: 'refused'; code: string; reason: string }>
}

export type ExecutionLeasesContext = {
  acquire(input: {
    operationId: string
    projectKey: string
    leaseId: string
    allowedWorkspaceIds: string[]
    maxConcurrentWorkers: number
    ttlMs: number
    allowExpansion: boolean
  }): Promise<
    | { status: 'acquired'; lease: ExecutionLeaseSnapshot }
    | { status: 'refused'; code: string; reason: string }
  >
  update(input: {
    projectKey: string
    leaseId: string
    allowedWorkspaceIds: string[]
    maxConcurrentWorkers: number
    ttlMs: number
  }): Promise<
    | { status: 'updated'; lease: ExecutionLeaseSnapshot }
    | { status: 'refused'; code: string; reason: string }
  >
  release(input: { projectKey: string; leaseId: string }): Promise<{ released: boolean }>
  status(input: {
    projectKey: string
    leaseId: string
  }): Promise<{ lease: ExecutionLeaseSnapshot | null }>
}

export type OwnerApprovalsContext = {
  submit(input: {
    operationId: string
    projectKey: string
    correlationId: string
    question: string
    options?: { id: string; label: string; description?: string }[]
    floor?: 'scope-change' | 'irreversible'
    batchWindowMs?: number
    /** Records a notice that waits on nobody. Requires ownerApprovals.updates@1. */
    informational?: true
    /** When the event a notice reports happened, in epoch ms. Send only when the host offers ownerApprovals.occurredAt@1. */
    occurredAt?: number
  }): Promise<{
    status: 'pending' | 'already_submitted'
    approvalId: string
    correlationId: string
  }>
  withdraw(input: { projectKey: string; correlationId: string }): Promise<{ withdrawn: boolean }>
  changes(input: {
    projectKey: string
    cursor?: string
    limit?: number
  }): Promise<{ items: OwnerApprovalResolution[]; cursor: string | null }>
}

export type FileItem = 'file' | 'folder'

export type FileReferencePlace =
  /** The same path in whichever checkout of the project has it. */
  | { kind: 'project'; path: string }
  /** One exact worktree or folder. */
  | { kind: 'workspace'; workspaceId: string; path: string }
  /** An item outside the project that the owner chose. Only this host can read the handle. */
  | { kind: 'external'; handle: string }

export type FileReference = {
  place: FileReferencePlace
  /** What it was when it was saved. */
  item?: FileItem
  /** Whole lines. Leave the digest out to learn the one they have now. */
  lines?: { start: number; end: number; digest?: string }
}

export type FileReferenceInspection = {
  state: 'available' | 'changed' | 'missing' | 'ambiguous' | 'offline' | 'unsupported'
  reason?: 'lines' | 'replaced' | 'outside' | 'workspace' | 'remote' | 'too_large'
  item?: FileItem
  lines?: { start: number; end: number; digest: string }
  /** The checkouts that have it. */
  workspaces?: { workspaceId: string; name: string }[]
}

export type FileReferencePickResult =
  | {
      status: 'picked'
      item: FileItem
      /** The workspace, or the item outside the project. Never where it is. */
      name: string
      place: Exclude<FileReferencePlace, { kind: 'project' }>
    }
  | { status: 'choosing' | 'cancelled' | 'busy' | 'unavailable' | 'unsupported' }

export type FileReferencesContext = {
  /** Desktop invocations only. Call again with the same ID while the answer is `choosing`. */
  pick(input: {
    projectKey: string
    operationId: string
    item: FileItem
  }): Promise<FileReferencePickResult>
  /** Up to 50 references. The results are in the same order. */
  inspect(input: {
    projectKey: string
    references: FileReference[]
  }): Promise<{ results: FileReferenceInspection[] }>
  /** Desktop invocations only. Checks the reference again before it opens anything. */
  open(input: {
    projectKey: string
    reference: FileReference
  }): Promise<{ opened: boolean; result: FileReferenceInspection }>
}
