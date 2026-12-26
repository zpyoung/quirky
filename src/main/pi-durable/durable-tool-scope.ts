import { createHash } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { isFloatingWorkspaceId } from '../../shared/floating-workspace-worktree'

/** Why a tool operation was refused before it touched anything. The worker shows the words. */
export class PiDurableToolRefusal extends Error {
  constructor(
    readonly code:
      | 'scope-unavailable'
      | 'moved-root'
      | 'not-a-directory'
      | 'path-escape'
      | 'symlink'
      | 'stopped'
      | 'approval-required'
      | 'approval-expired'
      | 'approval-denied'
      | 'approval-consumed'
      | 'outcome-unknown'
      | 'operation-conflict'
      | 'preimage-mismatch'
      | 'file-too-large'
      | 'binary-file'
      | 'file-missing'
      | 'not-a-file',
    message: string
  ) {
    super(message)
    this.name = 'PiDurableToolRefusal'
  }
}

/** The workspace a chat belongs to, as this execution host resolves it right now. */
export type PiDurableToolScope = {
  hostId: string
  workspaceId: string
  kind: 'folder' | 'worktree'
  /** The workspace root, resolved through links on this host. */
  root: string
  projectKey: string | null
  /** False when this host could establish no approved project grant for the workspace. */
  grantEstablished: boolean
}

export type PiDurableToolScopeSource = {
  hostId: string
  /** Absolute path of the workspace on this host, by the workspace's current directory policy. */
  resolveWorkspacePath: (workspaceId: string) => Promise<string>
  /** The folder this chat pinned at launch; a floating chat has no other stable root. */
  pinnedPath?: () => string | null
  /** Which project this workspace belongs to on this host; null when none can be told. */
  projectKey?: (workspaceId: string) => string | null | PromiseLike<string | null>
}

/**
 * Resolves a chat's workspace on the execution host before every tool operation. The first
 * resolution pins the root: a later operation that resolves elsewhere is a moved root and is
 * refused, so a grant made for one folder can never be spent on another.
 */
export class PiDurableToolScopeResolver {
  private pinned: PiDurableToolScope | null = null

  constructor(
    private readonly source: PiDurableToolScopeSource,
    private readonly workspaceId: string
  ) {}

  /** The pinned scope, once resolved; null until the first operation. */
  get current(): PiDurableToolScope | null {
    return this.pinned
  }

  private unavailable(): PiDurableToolRefusal {
    return new PiDurableToolRefusal(
      'scope-unavailable',
      'This chat\u2019s workspace cannot be found on this computer, so no tool ran.'
    )
  }

  private async grantKey(): Promise<string | null> {
    try {
      return (await this.source.projectKey?.(this.workspaceId)) ?? null
    } catch {
      throw this.unavailable()
    }
  }

  async resolve(): Promise<PiDurableToolScope> {
    let raw: string
    try {
      raw = await this.rawPath()
    } catch (error) {
      if (error instanceof PiDurableToolRefusal) {
        throw error
      }
      throw this.unavailable()
    }
    let root: string
    try {
      root = await realpath(raw)
    } catch {
      throw this.unavailable()
    }
    let isDirectory = false
    try {
      isDirectory = (await stat(root)).isDirectory()
    } catch {
      throw this.unavailable()
    }
    if (!isDirectory) {
      throw new PiDurableToolRefusal(
        'not-a-directory',
        'This chat\u2019s workspace is not a folder, so no tool ran.'
      )
    }
    if (this.pinned) {
      if (this.pinned.root !== root || this.pinned.workspaceId !== this.workspaceId) {
        throw new PiDurableToolRefusal(
          'moved-root',
          'This chat\u2019s workspace moved since its tools were approved, so no tool ran.'
        )
      }
      const projectKey = await this.grantKey()
      if (projectKey !== this.pinned.projectKey) {
        throw new PiDurableToolRefusal(
          'scope-unavailable',
          'This chat\u2019s workspace grant changed since its tools were approved, so no tool ran.'
        )
      }
      return this.pinned
    }
    const kind = this.workspaceId.startsWith('worktree:')
      ? 'worktree'
      : this.workspaceId.startsWith('folder:') || isFloatingWorkspaceId(this.workspaceId)
        ? 'folder'
        : null
    if (!kind) {
      throw new PiDurableToolRefusal(
        'scope-unavailable',
        'This chat has no folder or worktree workspace, so no tool ran.'
      )
    }
    const projectKey = await this.grantKey()
    this.pinned = {
      hostId: this.source.hostId,
      workspaceId: this.workspaceId,
      kind,
      root,
      projectKey,
      // A grant source that cannot name the workspace's project cannot authorize writes.
      grantEstablished: projectKey !== null
    }
    return this.pinned
  }
  private async rawPath(): Promise<string> {
    if (isFloatingWorkspaceId(this.workspaceId)) {
      const pinned = this.source.pinnedPath?.() ?? null
      if (!pinned) {
        throw new PiDurableToolRefusal(
          'scope-unavailable',
          'This chat has no pinned folder, so no tool ran.'
        )
      }
      return pinned
    }
    return this.source.resolveWorkspacePath(this.workspaceId)
  }
}

/** Binds an owner approval to the exact host, workspace, root and grant it was given under. */
export function durableScopeKey(scope: PiDurableToolScope): string {
  return createHash('sha256')
    .update(JSON.stringify([scope.hostId, scope.workspaceId, scope.root, scope.projectKey]))
    .digest('hex')
}
