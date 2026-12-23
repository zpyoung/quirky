import { isDescendantOrEqual } from '../../../ipc/filesystem-path-containment'
import { startCollectDeadline } from './collect-deadline'
import { realLocation } from './workspace-real-paths'

// Why its own limit: a folder that never answers must leave time to ask the windows.
const FOLDER_LOOKUP_MS = 1_000

/** Whether two real folders share files. One that could not be found can't be ruled out. */
export function foldersMayOverlap(a: string | null, b: string | null): boolean {
  return a === null || b === null || isDescendantOrEqual(a, b) || isDescendantOrEqual(b, a)
}

/** The windows with unsaved files in a workspace that may share files with the one at `realRoot`. */
export async function reportersMayOverlap<T extends { worktreeIds: ReadonlySet<string> }>(
  reporters: readonly T[],
  target: { workspaceId: string; realRoot: string | null },
  workspaceRoot: (workspaceId: string) => string | null,
  signal?: AbortSignal
): Promise<T[]> {
  const ids = new Set(reporters.flatMap((reporter) => [...reporter.worktreeIds]))
  const overlapping = new Set([target.workspaceId])
  const lookups = startCollectDeadline(FOLDER_LOOKUP_MS, signal)
  try {
    await Promise.all(
      [...ids].map(async (id) => {
        const folder = workspaceRoot(id)
        const real = folder === null ? null : await lookups.settle(realLocation(folder))
        if (foldersMayOverlap(real, target.realRoot)) {
          overlapping.add(id)
        }
      })
    )
  } finally {
    lookups.clear()
  }
  return reporters.filter((reporter) => [...reporter.worktreeIds].some((id) => overlapping.has(id)))
}
