import type { PreloadApi } from '../../../../preload/api-types'
import type { PRInfo } from '../../../../shared/github/pull-request-types'
import type { PRRefreshOutcome } from '../../../../shared/github/pull-request-refresh-types'
import { normalizeGitHubPRForBranchOutcome } from '../../../../shared/github/pull-request-for-branch-outcome'
import { translate } from '@/i18n/i18n'
import { callRuntimeResult } from './web-runtime-calls'
import { noopUnsubscribe } from './web-storage'

export type WebGitHubApi = NonNullable<PreloadApi['gh']>

export function createGitHubApi(): WebGitHubApi {
  return {
    viewer: () => Promise.resolve(null),
    refreshPRNow: async ({ candidate, reason }) => {
      const acceptMergedFallbackPR =
        candidate.linkedPRNumber == null &&
        candidate.fallbackPRNumber != null &&
        candidate.fallbackPRSource != null
      // an older server answers with the PR itself rather than an outcome
      const reply = await callRuntimeResult<PRRefreshOutcome | PRInfo | null>(
        'github.prForBranch',
        {
          repo: candidate.repoId ? `id:${candidate.repoId}` : candidate.repoPath,
          branch: candidate.branch,
          linkedPRNumber: candidate.linkedPRNumber ?? null,
          ...(candidate.linkedPRUrl ? { linkedPRUrl: candidate.linkedPRUrl } : {}),
          fallbackPRNumber: candidate.fallbackPRNumber ?? null,
          currentHeadOid: candidate.currentHeadOid ?? null,
          ...(reason ? { reason } : {}),
          ...(acceptMergedFallbackPR ? { acceptMergedFallbackPR: true } : {})
        }
      )
      return normalizeGitHubPRForBranchOutcome(reply)
    },
    enqueuePRRefresh: () => Promise.resolve(false),
    reportVisiblePRRefreshCandidates: () => Promise.resolve(false),
    onPRRefreshEvent: () => noopUnsubscribe,
    notifyWorkItemMutated: () => Promise.resolve(false),
    onWorkItemMutated: () => noopUnsubscribe,
    diagnoseAuth: () =>
      Promise.resolve({
        ok: false,
        message: translate('auto.web.web.preload.api.31bfe8ae1a', 'Unavailable in the web client.')
      } as never)
  } satisfies WebGitHubApi
}
