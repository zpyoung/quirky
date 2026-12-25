import { summarizePRCheckRollup } from '../../../../shared/pr-check-status'
import type { PRRefreshOutcome } from '../../../../shared/github/pull-request-refresh-types'
import type {
  PRConflictSummary,
  PRMergeableState,
  GitHubPRStack
} from '../../../../shared/github/pull-request-types'
import { mapPRState } from '../../mappers'
import { checkAccountBlocker } from '../check/check-account-blocker'
import type { OwnerRepo } from '../../gh-utils'
import type { PullRequestLookupData } from './pull-request-lookup-data'
import type { GitHubRepositoryMergeMetadata } from './../detect/repository-merge-metadata-cache'

export function assemblePRRefreshFoundOutcome(args: {
  data: PullRequestLookupData
  dataRepo: OwnerRepo | null
  dataHeadRepo: OwnerRepo | null
  stack: GitHubPRStack | undefined
  mergeable: PRMergeableState
  stackMergeMetadata: GitHubRepositoryMergeMetadata | undefined
  confirmedContainedHeadOid: string | null
  headDivergedFromMergedPRAtOid: string | null
  conflictSummary: PRConflictSummary | undefined
}): PRRefreshOutcome {
  const {
    data,
    dataRepo,
    dataHeadRepo,
    stack,
    mergeable,
    stackMergeMetadata,
    confirmedContainedHeadOid,
    headDivergedFromMergedPRAtOid,
    conflictSummary
  } = args
  const mergeMethodSettings = stackMergeMetadata?.mergeMethodSettings ?? data.mergeMethodSettings
  const checksSummary = summarizePRCheckRollup(data.statusCheckRollup)
  const checksAccountBlocker =
    data.checksUnavailable === false && data.checksAccountBlockerChecked
      ? (checkAccountBlocker(data.statusCheckRollup) ?? null)
      : undefined
  return {
    kind: 'found',
    fetchedAt: Date.now(),
    pr: {
      number: data.number,
      title: data.title,
      state: mapPRState(data.state, data.isDraft),
      url: data.url,
      checksStatus: checksSummary.state === 'none' ? 'neutral' : checksSummary.state,
      ...(data.checksUnavailable === false ? { checksSummary } : {}),
      ...(checksAccountBlocker !== undefined ? { checksAccountBlocker } : {}),
      updatedAt: data.updatedAt,
      mergeable,
      ...(data.reviewDecision !== undefined ? { reviewDecision: data.reviewDecision } : {}),
      ...(data.autoMergeEnabled !== undefined ? { autoMergeEnabled: data.autoMergeEnabled } : {}),
      ...(data.autoMergeAllowed !== undefined ? { autoMergeAllowed: data.autoMergeAllowed } : {}),
      ...(stackMergeMetadata || data.mergeQueueRequired !== undefined
        ? {
            mergeQueueRequired: stackMergeMetadata
              ? stackMergeMetadata.mergeQueueRequired
              : data.mergeQueueRequired
          }
        : {}),
      ...(mergeMethodSettings ? { mergeMethodSettings } : {}),
      ...(data.mergeStateStatus !== undefined ? { mergeStateStatus: data.mergeStateStatus } : {}),
      ...(stack ? { stack } : {}),
      headSha: data.headRefOid,
      ...(confirmedContainedHeadOid ? { confirmedContainedHeadOid } : {}),
      ...(headDivergedFromMergedPRAtOid ? { headDivergedFromMergedPRAtOid } : {}),
      ...(data.baseRefName ? { baseRefName: data.baseRefName } : {}),
      // GitHub merges a stack down to its base, so the parent need not land first.
      ...(data.mergeDependency && !stack ? { mergeDependency: data.mergeDependency } : {}),
      ...(data.headRefName ? { headRefName: data.headRefName } : {}),
      ...(data.author === undefined ? {} : { authorLogin: data.author?.login ?? null }),
      prRepo: dataRepo ?? undefined,
      headRepo: dataHeadRepo ?? undefined,
      conflictSummary
    }
  }
}
