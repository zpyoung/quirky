import type { OwnerRepo } from '../../gh-utils'
import type { GhExecOptions } from './../github-exec-scope'
import { detectRepositoryMergeMetadata } from './repository-merge-metadata'
import type { MainWorkItem } from './../map/work-item-field-coercion'
import type { GitHubRepositoryMergeMetadata } from './repository-merge-metadata-cache'

/** Identify a dependency only when its head lives in the PR's target repository. */
export function workItemMergeDependency(
  item: Pick<MainWorkItem, 'number' | 'baseRefName'>,
  metadata: GitHubRepositoryMergeMetadata
): Pick<MainWorkItem, 'mergeDependency'> {
  if (!metadata.defaultBranchName || item.baseRefName === metadata.defaultBranchName) {
    return { mergeDependency: undefined }
  }
  const parent = metadata.openPullRequests?.find(
    (pr) => pr.number !== item.number && pr.headRefName === item.baseRefName
  )
  return {
    mergeDependency: parent ? { number: parent.number, headRefName: parent.headRefName } : undefined
  }
}
export async function hydrateWorkItemRepositoryMergeMetadata(
  items: MainWorkItem[],
  ownerRepo: OwnerRepo | null,
  ghOptions: GhExecOptions,
  executionScope?: string
): Promise<MainWorkItem[]> {
  const hasPullRequest = items.some((item) => item.type === 'pr')
  if (!ownerRepo || !hasPullRequest) {
    return items
  }
  // Why: merge settings are repo-level, so one cached probe keeps Tasks rows accurate without per-PR GraphQL fan-out.
  const mergeMetadata = await detectRepositoryMergeMetadata(
    ownerRepo,
    undefined,
    ghOptions,
    executionScope
  )
  if (
    !mergeMetadata.mergeMethodSettings &&
    mergeMetadata.autoMergeAllowed === null &&
    !mergeMetadata.openPullRequests
  ) {
    return items
  }
  return items.map((item) =>
    item.type === 'pr'
      ? {
          ...item,
          ...workItemMergeDependency(item, mergeMetadata),
          ...(mergeMetadata.autoMergeAllowed !== null
            ? { autoMergeAllowed: mergeMetadata.autoMergeAllowed }
            : {}),
          ...(mergeMetadata.mergeMethodSettings
            ? { mergeMethodSettings: mergeMetadata.mergeMethodSettings }
            : {})
        }
      : item
  )
}
