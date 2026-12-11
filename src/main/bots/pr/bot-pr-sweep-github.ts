import { BOT_PR_SWEEP_MAX_PAGES, BOT_PR_SWEEP_PAGE_SIZE } from '../../../shared/bots/bot-limits'
import type { PRRefreshOutcome } from '../../../shared/github/pull-request-refresh-types'
import type { ListWorkItemsResult } from '../../../shared/github/work-item-types'
import { observeExactLookupRateLimits } from '../../github/client/lookup/exact-lookup-rate-limit-observer'
import { BotPRSweepRateLimited, type BotPRSweepDeps, type BotSweptPR } from './bot-pr-sweep'
import type { BotPRRepo } from './bot-pr-worktrees'

type ListedWorkItem = { type: string; number: number; url: string; branchName?: string }

/** The GitHub client calls the sweep makes, as the client returns them. */
export type BotPRSweepGitHubClient = {
  readPR(repo: BotPRRepo, number: number): Promise<PRRefreshOutcome>
  listPRs(
    repo: BotPRRepo,
    query: string,
    page: number,
    limit: number
  ): Promise<Pick<ListWorkItemsResult<ListedWorkItem>, 'items' | 'errors'>>
}

const RATE_LIMIT_MESSAGE = /rate limit/i

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * The sweep's reads over the GitHub client. A rate limit, whether the client throws it, reports
 * it in its result or hides it behind a successful REST fallback, becomes `BotPRSweepRateLimited`
 * so the sweep stops at the first one. Listing reads up to `BOT_PR_SWEEP_MAX_PAGES` pages,
 * stopping at the first short page.
 */
export function botPRSweepGitHub(
  client: BotPRSweepGitHubClient,
  warn: (message: string, fields?: Record<string, unknown>) => void
): Pick<BotPRSweepDeps, 'readPR' | 'listAuthoredOpenPRs'> {
  return {
    readPR: async (repo, number) => {
      const { value: outcome, rateLimited } = await observeExactLookupRateLimits(() =>
        client.readPR(repo, number)
      )
      if (outcome.kind === 'upstream-error' && outcome.errorType === 'rate_limited') {
        throw new BotPRSweepRateLimited(outcome.message)
      }
      if (rateLimited) {
        throw new BotPRSweepRateLimited('GitHub rate-limited the PR read; a fallback answered it.')
      }
      return outcome.kind === 'found' ? outcome.pr : null
    },
    listAuthoredOpenPRs: async (repo, login) => {
      const prs: BotSweptPR[] = []
      for (let page = 1; page <= BOT_PR_SWEEP_MAX_PAGES; page++) {
        let listed: Awaited<ReturnType<BotPRSweepGitHubClient['listPRs']>>
        try {
          listed = await client.listPRs(
            repo,
            `is:pr is:open author:${login}`,
            page,
            BOT_PR_SWEEP_PAGE_SIZE
          )
        } catch (error) {
          const message = errorMessage(error)
          if (RATE_LIMIT_MESSAGE.test(message)) {
            throw new BotPRSweepRateLimited(message)
          }
          warn('the PR sweep could not list a repo', { repoId: repo.id, page, error: message })
          return prs
        }
        const failure = listed.errors?.prs
        if (failure?.type === 'rate_limited') {
          throw new BotPRSweepRateLimited(failure.message)
        }
        if (failure !== undefined) {
          warn('the PR sweep could not list a repo', {
            repoId: repo.id,
            page,
            error: failure.message
          })
          return prs
        }
        for (const item of listed.items) {
          if (item.type === 'pr') {
            prs.push({ number: item.number, url: item.url, headRefName: item.branchName ?? null })
          }
        }
        if (listed.items.length < BOT_PR_SWEEP_PAGE_SIZE) {
          break
        }
      }
      return prs
    }
  }
}
