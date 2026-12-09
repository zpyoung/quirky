import { normalizeRuntimePathForComparison } from '../../../shared/cross-platform-path'
import {
  forgetLocalWatchRoot,
  noteLocalWatchRootHeld,
  setLocalWatchRequestFailed
} from '@/components/editor/reload-from-disk/editor-watch-pause-store'
import type { EditorExternalWatchTarget } from './editor-external-watch-targets'

type WatchRootArgs = { worktreePath: string; connectionId: string | undefined }

type HeldWatchRoot = {
  args: WatchRootArgs
  consumers: number
  installed: Promise<void>
  failed: boolean
  /** Bumped by each request and by release, so a superseded completion can't touch pause state. */
  requestGeneration: number
}

/** Local and SSH watch roots held by this renderer, counted per physical root. */
export type HeldWatchRoots = Map<string, HeldWatchRoot>

// Why: main keeps one listener per renderer and root, so two workspace ids on one directory must share one watch.
function getWatchRootKey(target: WatchRootArgs): string {
  return `${target.connectionId ?? 'local'}::${normalizeRuntimePathForComparison(target.worktreePath)}`
}

/** Resolves once the root's watch request has settled, including when another consumer started it. */
export function acquireWatchRoot(
  roots: HeldWatchRoots,
  target: EditorExternalWatchTarget,
  onError: (error: unknown) => void
): Promise<void> {
  const key = getWatchRootKey(target)
  const held = roots.get(key)
  if (held) {
    held.consumers += 1
    // Why: a failed request is not a watch; the next workspace to need this root retries it.
    if (held.failed) {
      requestWatch(held, onError)
    }
    return held.installed
  }
  const root: HeldWatchRoot = {
    args: { worktreePath: target.worktreePath, connectionId: target.connectionId },
    consumers: 1,
    installed: Promise.resolve(),
    failed: false,
    requestGeneration: 0
  }
  roots.set(key, root)
  if (root.args.connectionId === undefined) {
    noteLocalWatchRootHeld(root.args.worktreePath)
  }
  requestWatch(root, onError)
  return root.installed
}

function requestWatch(root: HeldWatchRoot, onError: (error: unknown) => void): void {
  root.failed = false
  const generation = ++root.requestGeneration
  // Only the latest request of a still-held root speaks for this renderer's pause state.
  const isLocal = () =>
    root.args.connectionId === undefined && root.requestGeneration === generation
  root.installed = window.api.fs.watchWorktree(root.args).then(
    () => {
      // Main pushes capacity and unwatchable pauses itself; only a rejected request is ours to report.
      if (isLocal()) {
        setLocalWatchRequestFailed(root.args.worktreePath, false)
      }
    },
    (error: unknown) => {
      root.failed = true
      // An unwatched local root has no auto-reload; the editor's reload control says so.
      if (isLocal()) {
        setLocalWatchRequestFailed(root.args.worktreePath, true)
      }
      onError(error)
    }
  )
}

function forgetHeldLocalRoot(held: HeldWatchRoot): void {
  held.requestGeneration += 1
  if (held.args.connectionId === undefined) {
    forgetLocalWatchRoot(held.args.worktreePath)
  }
}

export function releaseWatchRoot(roots: HeldWatchRoots, target: EditorExternalWatchTarget): void {
  const key = getWatchRootKey(target)
  const held = roots.get(key)
  if (!held) {
    return
  }
  held.consumers -= 1
  if (held.consumers > 0) {
    return
  }
  roots.delete(key)
  forgetHeldLocalRoot(held)
  void window.api.fs.unwatchWorktree(held.args)
}

export function releaseAllWatchRoots(roots: HeldWatchRoots): void {
  for (const held of roots.values()) {
    forgetHeldLocalRoot(held)
    void window.api.fs.unwatchWorktree(held.args)
  }
  roots.clear()
}
