import { execFileSync } from 'node:child_process'
import type { FrameLocator, Locator, Page } from '@stablyai/playwright-test'
import type {} from '../../../src/preload/api-types'
import type {
  GitBranchCompareResult,
  GitBranchCompareSummary
} from '../../../src/shared/git-diff-compare-types'
import {
  GIT_REVIEW_BEHAVIOR_METHOD,
  GitReviewBehaviorResultSchema
} from '../../../src/shared/rpc-contract/review-behavior-params'
import { expect } from './quirky-app'
import { attachRepoAndOpenTerminal } from './quirky-restart'
import { waitForSessionReady } from './store'
import { explorerFrame, type PhoneRequest } from './system-explorer-panel'
import { createTurnChangesRepo, numberedLines, type TurnChangesRepo } from './turn-changes-repo'

export const RETRY_FILE = 'src/reconnect.ts'
export const LIMIT_LINE = '  if (attempts >= MAX_ATTEMPTS) return\n'
export const SHOW_RETRY = `Show change: Retry limit changed, reconnect in ${RETRY_FILE}`
export const COMPARED = { timeout: 180_000 }

export function gitIn(repo: TurnChangesRepo, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=E2E', '-c', 'user.email=e2e@test.local', ...args], {
    cwd: repo.path,
    encoding: 'utf8',
    stdio: 'pipe'
  }).trim()
}

/** A branch whose one commit takes the retry limit out, and touches a file without behavior. */
export function createReviewRepo(): TurnChangesRepo {
  const repo = createTurnChangesRepo()
  gitIn(repo, 'switch', '-c', 'feature')
  repo.write(RETRY_FILE, repo.read(RETRY_FILE).replace(LIMIT_LINE, ''))
  repo.write('src/queue.ts', numberedLines('queue', 5))
  gitIn(repo, 'commit', '-am', 'let reconnect go on')
  return repo
}

export async function openRepo(page: Page, repo: TurnChangesRepo): Promise<string> {
  await waitForSessionReady(page)
  await page.setViewportSize({ width: 1920, height: 1080 })
  const worktreeId = await attachRepoAndOpenTerminal(page, repo.path)
  await page.evaluate(async () => {
    const state = window.__store?.getState()
    await state?.updateSettings({ pluginSystemEnabled: true, diffDefaultView: 'side-by-side' })
    state?.setRightSidebarOpen(false)
    await window.api.plugins.refresh()
  })
  return worktreeId
}

/** Has the renderer learn where the branch is now, as an open Source Control panel does. */
export async function refreshBranch(
  page: Page,
  worktreeId: string
): Promise<GitBranchCompareSummary> {
  const compare = await page.evaluate(async (id): Promise<GitBranchCompareResult> => {
    const reply = await window.api.runtime.call({
      method: 'git.branchCompare',
      params: { worktree: `id:${id}`, baseRef: 'main' }
    })
    if (!reply.ok) {
      throw new Error(reply.error.message)
    }
    // SAFETY: the runtime under test answers this method with this type.
    return reply.result as GitBranchCompareResult
  }, worktreeId)
  await page.evaluate(
    ({ id, summary, entries }) =>
      window.__store?.setState((current) => ({
        gitBranchCompareSummaryByWorktree: {
          ...current.gitBranchCompareSummaryByWorktree,
          [id]: summary
        },
        gitBranchChangesByWorktree: { ...current.gitBranchChangesByWorktree, [id]: entries }
      })),
    { id: worktreeId, ...compare }
  )
  return compare.summary
}

export async function openBranchDiff(page: Page, repo: TurnChangesRepo, worktreeId: string) {
  const summary = await refreshBranch(page, worktreeId)
  await page.evaluate(
    ({ id, folder, compare }) => window.__store?.getState().openBranchAllDiffs(id, folder, compare),
    { id: worktreeId, folder: repo.path, compare: summary }
  )
  await expect(diffLine(page, 'queue05 = 500')).toBeVisible({ timeout: 30_000 })
}

export const diffLine = (page: Page, words: string): Locator =>
  page
    .locator('.modified-in-monaco-diff-editor .view-line:visible')
    .filter({ hasText: words })
    .first()

export const behaviorToggle = (scope: Page | Locator): Locator =>
  scope.getByRole('button', { name: 'Behavior', exact: true })

/** The list beside a diff. */
export const behaviorList = (page: Page): Locator =>
  page.getByRole('complementary', { name: 'Behavioral changes', exact: true })

/** Goes on from the list beside a diff to the explorer. */
export async function showInExplorer(page: Page): Promise<FrameLocator> {
  const open = behaviorList(page).getByRole('button', { name: 'Show in System Explorer' })
  await expect(open).toBeVisible(COMPARED)
  await open.click()
  return explorerFrame(page)
}

/** What a phone is told about the branch of a review repository. */
export async function askAboutBranch(
  request: PhoneRequest,
  repo: TurnChangesRepo,
  workspaceId: string
) {
  const answer = await request(GIT_REVIEW_BEHAVIOR_METHOD, {
    member: { workspaceId },
    provider: 'git',
    comparison: {
      mode: 'merge-base',
      base: gitIn(repo, 'rev-parse', 'main'),
      head: gitIn(repo, 'rev-parse', 'feature')
    }
  })
  return GitReviewBehaviorResultSchema.parse(answer).behavior
}
