import type { ObjectiveWorkspaceManifestEntry } from './objective-workspace-manifest-digest'

/** One reading of a workspace's files, to judge recorded reviews by. */
export type RequirementFiles = {
  /** Null when nobody could read them, which proves nothing either way. */
  tree: readonly ObjectiveWorkspaceManifestEntry[] | null
  read: 'yes' | 'timed_out' | 'failed'
  /** When this reading began, so a claim never says it is newer than the files it is about. */
  asOfMs: number
}
