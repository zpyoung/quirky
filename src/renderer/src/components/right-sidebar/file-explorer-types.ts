import type { ExecutionHostId } from '../../../../shared/execution-host'
import type { DirEntryCursor } from '../../../../shared/file-dir-page'

export type FileExplorerOperationOwner =
  | { kind: 'local' }
  | { kind: 'ssh'; connectionId: string }
  | { kind: 'runtime'; environmentId: string; executionHostId: ExecutionHostId }
  | { kind: 'unresolved' }

export type TreeNode = {
  name: string
  path: string
  relativePath: string
  isDirectory: boolean
  isSymlink?: boolean
  /** Inferred from an opened link, not the parent's latest host listing. */
  isDirectoryFromOpenedLink?: boolean
  depth: number
  /** Host snapshot that produced this node. Destructive actions fail closed without it. */
  operationOwner?: FileExplorerOperationOwner
}

/** The host's last listed entry of a partly listed folder; the next page starts after it. */
export type FileExplorerDirMore = { after: DirEntryCursor }

/** Why no `loading` here: see file-explorer-loading-dirs.ts — identity changes re-walk the tree. */
export type DirCache = {
  error?: string
  children: TreeNode[]
  operationOwner?: FileExplorerOperationOwner
  /** Present while the host holds entries not yet listed here. */
  more?: FileExplorerDirMore
  /** Listed in pages because it is too big for one remote reply; a refresh pages straight away. */
  paged?: true
}

/**
 * How a full tree refresh ended.
 *
 * Why three states, not a boolean: a caller that dropped its own pending dir refreshes because the
 * tree refresh covered them must re-issue on `superseded` (someone newer owns those reads) but NOT
 * on `root-unreadable` — there the transport is down, and re-issuing buys one dead timeout per dir.
 */
export type FileExplorerTreeRefreshOutcome = 'refreshed' | 'superseded' | 'root-unreadable'
