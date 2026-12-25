import type { OwnerRepo } from '../../gh-utils'
import type { GhExecOptions } from './../github-exec-scope'
import { workItemMergeDependency } from './../detect/hydrate-work-item-merge-metadata'
import { detectRepositoryMergeMetadata } from './../detect/repository-merge-metadata'
import { mapPRState } from '../../mappers'
import {
  normalizePullRequestLookupData,
  type PullRequestLookupData
} from './pull-request-lookup-data'
export async function hydratePullRequestLookupData(
  ownerRepo: OwnerRepo,
  data: PullRequestLookupData,
  ghOptions: GhExecOptions,
  executionScope: string
): Promise<PullRequestLookupData> {
  const normalized = normalizePullRequestLookupData(data)
  const hasRichMergeFields =
    'reviewDecision' in data || 'mergeStateStatus' in data || 'autoMergeRequest' in data
  const mergeMetadata =
    hasRichMergeFields && mapPRState(data.state, data.isDraft) === 'open'
      ? await detectRepositoryMergeMetadata(
          ownerRepo,
          normalized.stack?.baseRefName ?? normalized.baseRefName,
          ghOptions,
          executionScope
        )
      : undefined
  return {
    ...normalized,
    ...(mergeMetadata ? workItemMergeDependency(normalized, mergeMetadata) : {}),
    ...(mergeMetadata ? { mergeQueueRequired: mergeMetadata.mergeQueueRequired } : {}),
    ...(mergeMetadata ? { autoMergeAllowed: mergeMetadata.autoMergeAllowed } : {}),
    ...(mergeMetadata?.mergeMethodSettings
      ? { mergeMethodSettings: mergeMetadata.mergeMethodSettings }
      : {})
  }
}
