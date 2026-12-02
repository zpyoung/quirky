// Codex has no read-only sandbox here, so a brainstorm only flags what a turn changed outside the
// session folder and the scratch dir.

import { isAbsolute, relative, resolve } from 'node:path'
import type { TurnChangesFile } from '../../../shared/agent-session-journal-v1-items'

function insideOrEqual(directory: string, path: string): boolean {
  const from = relative(directory, path)
  return from === '' || (!from.startsWith('..') && !isAbsolute(from))
}

/** The changed paths that are neither in the session folder nor in the scratch dir. */
export function brainstormPathsOutside(
  files: readonly TurnChangesFile[],
  workspacePath: string,
  allowedDirectories: readonly string[]
): string[] {
  const outside = files
    .flatMap((file) => [file.path, ...(file.oldPath ? [file.oldPath] : [])])
    .filter((path) => {
      const absolute = resolve(workspacePath, path)
      return !allowedDirectories.some((directory) => insideOrEqual(directory, absolute))
    })
  return [...new Set(outside)]
}
