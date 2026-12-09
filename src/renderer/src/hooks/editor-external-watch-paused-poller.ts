import { isExternalReloadableEditorTab } from '@/components/editor/editor-autosave'
import { useAppStore } from '@/store'
import type { OpenFile } from '@/store/slices/editor'
import { relativePathInsideRoot } from '../../../shared/cross-platform-path'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host'
import type { PathStat } from '../../../shared/path-stat'
import {
  getHeldWatchRoot,
  localWatchRoot,
  type HeldWatchRoot,
  type HeldWatchRoots
} from './editor-external-watch-local-roots'
import { reconcileEditorFileAfterPoll } from './editor-external-watch-overflow'
import {
  getOpenFileRuntimeOwner,
  type EditorExternalWatchTarget
} from './editor-external-watch-targets'

type PolledStat = PathStat | null

type RootPoll = {
  pending: boolean
  stats: Map<string, PolledStat>
}

function isLocalEditorFile(file: OpenFile): boolean {
  return (
    isExternalReloadableEditorTab(file) &&
    getOpenFileRuntimeOwner(file) === null &&
    !file.externalSshTargetId &&
    (file.operationProvenance?.generation.route.executionHostId ?? LOCAL_EXECUTION_HOST_ID) ===
      LOCAL_EXECUTION_HOST_ID
  )
}

async function statOpenFile(filePath: string): Promise<PolledStat | undefined> {
  try {
    const stat = await window.api.fs.stat({ filePath })
    return stat.isDirectory ? null : stat
  } catch (error) {
    // Electron forwards the error message, not Node's error code.
    return error instanceof Error &&
      /^(?:Error invoking remote method 'fs:stat': )?(?:Error: )?ENOENT:/.test(error.message)
      ? null
      : undefined
  }
}

export function createPausedEditorPoller(
  roots: HeldWatchRoots,
  findTargets: (rootPath: string) => readonly EditorExternalWatchTarget[]
): { poll: (rootPath: string) => void; reset: (rootPath: string) => void } {
  // Root identity changes on unwatch/reacquire, so late stats cannot apply to the next owner.
  const polls = new WeakMap<HeldWatchRoot, RootPoll>()

  return {
    poll(rootPath) {
      const args = localWatchRoot(rootPath)
      const root = getHeldWatchRoot(roots, args)
      if (!root || polls.get(root)?.pending) {
        return
      }
      const targetIds = new Set(findTargets(rootPath).map((target) => target.worktreeId))
      const paths = new Set<string>()
      for (const file of useAppStore.getState().openFiles) {
        if (
          targetIds.has(file.worktreeId) &&
          isLocalEditorFile(file) &&
          relativePathInsideRoot(rootPath, file.filePath)
        ) {
          paths.add(file.filePath)
        }
      }
      if (paths.size === 0) {
        polls.delete(root)
        return
      }

      const poll = polls.get(root) ?? { pending: false, stats: new Map<string, PolledStat>() }
      poll.pending = true
      polls.set(root, poll)
      for (const path of poll.stats.keys()) {
        if (!paths.has(path)) {
          poll.stats.delete(path)
        }
      }
      void Promise.all(
        Array.from(paths, async (path) => [path, await statOpenFile(path)] as const)
      ).then((rows) => {
        if (getHeldWatchRoot(roots, args) !== root || polls.get(root) !== poll) {
          return
        }
        poll.pending = false
        let changed: Map<string, boolean> | undefined
        for (const [path, stat] of rows) {
          if (stat === undefined) {
            continue
          }
          const previous = poll.stats.get(path)
          poll.stats.set(path, stat)
          // With no baseline, reconcile once to catch writes between native watch loss and the first tick.
          if (
            stat === null
              ? previous !== null
              : !previous || stat.mtime !== previous.mtime || stat.size !== previous.size
          ) {
            ;(changed ??= new Map()).set(path, stat !== null)
          }
        }
        if (!changed) {
          return
        }
        const targets = new Map(findTargets(rootPath).map((target) => [target.worktreeId, target]))
        for (const file of useAppStore.getState().openFiles) {
          const exists = changed.get(file.filePath)
          const target = targets.get(file.worktreeId)
          if (
            exists !== undefined &&
            target &&
            targetIds.has(file.worktreeId) &&
            isLocalEditorFile(file)
          ) {
            reconcileEditorFileAfterPoll(target, file, exists)
          }
        }
      })
    },
    reset(rootPath) {
      const root = getHeldWatchRoot(roots, localWatchRoot(rootPath))
      if (root) {
        polls.delete(root)
      }
    }
  }
}
