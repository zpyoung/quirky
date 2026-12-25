import { OBJECTIVE_GIT_EXEC_PATH_BATCH_SIZE } from '../../shared/fork-heimdall/objective-git-exec-shapes'
import {
  objectiveGitCommandForTarget,
  objectiveWorkspacePathExists,
  type ObjectiveWorkspaceTarget
} from './content-identity'

/** Returns the first removed path that `git commit -- <path>` would restore, or null once staged. */
export async function stageObjectiveTerritoryPaths(
  target: ObjectiveWorkspaceTarget,
  paths: string[]
): Promise<string | null> {
  const runGit = objectiveGitCommandForTarget(target)
  for (let index = 0; index < paths.length; index += OBJECTIVE_GIT_EXEC_PATH_BATCH_SIZE) {
    const batch = paths.slice(index, index + OBJECTIVE_GIT_EXEC_PATH_BATCH_SIZE)
    const listed = await runGit([
      'ls-files',
      '--cached',
      '--others',
      '-z',
      '--',
      ...batch.map((path) => `:(literal)${path}`)
    ])
    const known = new Set(listed.stdout.split('\0'))
    const pathspecs: string[] = []
    for (const path of batch) {
      if (known.has(path)) {
        pathspecs.push(`:(literal)${path}`)
      } else if (await objectiveWorkspacePathExists(target, path)) {
        // Still reachable through a new symlink or nested repository, which git commit follows.
        return path
      }
    }
    // git add rejects the whole batch if a path left both the index and the disk (git rm, git mv).
    if (pathspecs.length > 0) {
      await runGit(['add', '--', ...pathspecs])
    }
  }
  return null
}
