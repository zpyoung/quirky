import {
  objectiveGitCommandForTarget,
  observeGitWorkspaceState,
  type ObjectiveWorkspaceTarget
} from './content-identity'
import {
  listAllTreeEntryFingerprints,
  workingGitlinkFingerprint
} from './git-tree-entry-fingerprint'
import {
  objectiveWorkspaceManifestDigest,
  type ObjectiveWorkspaceManifestEntry
} from './objective-workspace-manifest-digest'

const DELETED = 'deleted'

/**
 * Lists the working-tree content of a Git workspace.
 *
 * The committed entries are merged with the dirty ones rather than being folded in alongside the
 * tree id, because the landing path compares this content across a commit: content that was dirty and
 * is then committed unmodified has to read identically on both sides, and anything that carries
 * `HEAD^{tree}` cannot.
 */
export async function observeGitWorktreeManifest(
  target: ObjectiveWorkspaceTarget
): Promise<ObjectiveWorkspaceManifestEntry[]> {
  const runGit = objectiveGitCommandForTarget(target)
  const observed = await observeGitWorkspaceState(target)
  const merged =
    observed.treeOid === 'unborn'
      ? new Map<string, string>()
      : await listAllTreeEntryFingerprints({
          target,
          runGit,
          treeOid: observed.treeOid,
          repositoryPrefix: '',
          gitlink: workingGitlinkFingerprint(target, runGit, '')
        })

  for (const entry of observed.dirty) {
    if (entry.fingerprint === DELETED) {
      merged.delete(entry.path)
      continue
    }
    merged.set(entry.path, entry.fingerprint)
  }

  return [...merged]
    .map(([path, fingerprint]) => ({ path, fingerprint }))
    .sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0))
}

export async function computeGitWorktreeContentDigest(
  target: ObjectiveWorkspaceTarget
): Promise<string> {
  return objectiveWorkspaceManifestDigest(await observeGitWorktreeManifest(target))
}
