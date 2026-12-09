// ─── Filesystem ─────────────────────────────────────────────
export type FilesystemPathFlavor = 'posix' | 'win32'

export type DirEntry = {
  name: string
  isDirectory: boolean
  isSymlink: boolean
}

export type FileDocument = {
  filePath: string
  relativePath: string
  basename: string
  name: string
}

export type MarkdownDocument = FileDocument

// ─── Filesystem watcher ─────────────────────────────────────
export type FsChangeEvent = {
  kind: 'create' | 'update' | 'delete' | 'rename' | 'overflow'
  absolutePath: string
  oldAbsolutePath?: string
  isDirectory?: boolean
}

export type FsChangedPayload = {
  worktreePath: string
  events: FsChangeEvent[]
  /** SSH connection the root was watched on; absent for local roots. Lets the renderer tell a local and an SSH root at the same path apart. */
  connectionId?: string
  /** Set on an overflow sent because the watch was down (re-watch, late install, reconnect), not because events were too many. */
  resync?: true
  /** Local crash-fuse poll: stat open editor files. An optional overflow is for Explorer only. */
  watchStillDown?: true
}

/** Main -> renderer: auto-reload for a local watch root stopped (crash-fuse cooldown, capacity wait, unwatchable root, dropped watch) or resumed. */
export type FsWatchPausedPayload = {
  /** The watch root path, spelled as in FsChangedPayload.worktreePath. */
  worktreePath: string
  paused: boolean
}
