/**
 * How the versions of a branch diff and of a merge request behave differently, end to end: Code
 * Intelligence compares commits of a real repository, beside the diffs a reviewer works in.
 */

import { execFileSync } from 'node:child_process'
import type { ElectronApplication, Locator, Page } from '@stablyai/playwright-test'
import type {} from '../../src/preload/api-types'
import type {
  GitBranchCompareResult,
  GitBranchCompareSummary
} from '../../src/shared/git-diff-compare-types'
import type { GitLabWorkItemDetails } from '../../src/shared/gitlab-types'
import { BEHAVIOR_ANALYZER, turnOnAnalyzer } from './helpers/behavior-analyzer'
import { capture } from './helpers/plugin-agent-chat-steps'
import { expect, test } from './helpers/quirky-app'
import { attachRepoAndOpenTerminal } from './helpers/quirky-restart'
import { installRuntimeCallStubs, type RuntimeCallStubGlobal } from './helpers/runtime-call-stubs'
import { waitForSessionReady } from './helpers/store'
import {
  createTurnChangesRepo,
  numberedLines,
  type TurnChangesRepo
} from './helpers/turn-changes-repo'

const RETRY_FILE = 'src/reconnect.ts'
const LIMIT_LINE = '  if (attempts >= MAX_ATTEMPTS) return\n'
const SHOW_RETRY = `Show change: Retry limit changed, reconnect in ${RETRY_FILE}`
const DRAFT = 'Why may this go on forever?'
const COMPARED = { timeout: 180_000 }
const MR_TITLE = 'Let reconnect go on'

function git(repo: TurnChangesRepo, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=E2E', '-c', 'user.email=e2e@test.local', ...args], {
    cwd: repo.path,
    encoding: 'utf8',
    stdio: 'pipe'
  }).trim()
}

/** A branch whose one commit takes the retry limit out, and touches a file without behavior. */
function createReviewRepo(): TurnChangesRepo {
  const repo = createTurnChangesRepo()
  git(repo, 'switch', '-c', 'feature')
  repo.write(RETRY_FILE, repo.read(RETRY_FILE).replace(LIMIT_LINE, ''))
  repo.write('src/queue.ts', numberedLines('queue', 5))
  git(repo, 'commit', '-am', 'let reconnect go on')
  return repo
}

async function openRepo(page: Page, repo: TurnChangesRepo): Promise<string> {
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
async function refreshBranch(page: Page, worktreeId: string): Promise<GitBranchCompareSummary> {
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

async function openBranchDiff(page: Page, repo: TurnChangesRepo, worktreeId: string) {
  const summary = await refreshBranch(page, worktreeId)
  await page.evaluate(
    ({ id, folder, compare }) => window.__store?.getState().openBranchAllDiffs(id, folder, compare),
    { id: worktreeId, folder: repo.path, compare: summary }
  )
  await expect(diffLine(page, 'queue05 = 500')).toBeVisible({ timeout: 30_000 })
}

const diffLine = (page: Page, words: string): Locator =>
  page
    .locator('.modified-in-monaco-diff-editor .view-line:visible')
    .filter({ hasText: words })
    .first()

const toggle = (scope: Page | Locator): Locator =>
  scope.getByRole('button', { name: 'Behavior', exact: true })

const list = (page: Page): Locator =>
  page.getByRole('complementary', { name: 'Behavioral changes', exact: true })

const change = (scope: Locator): Locator =>
  scope.getByRole('listitem', { name: 'Retry limit changed' })

/** A hidden window has no focus of its own, so this asks which element would get the keys. */
const expectKeyboardIn = (target: Locator): Promise<void> =>
  expect.poll(() => target.evaluate((node) => node === document.activeElement)).toBe(true)

test.describe('behavior of the versions in a review', () => {
  test.setTimeout(600_000)

  test('a branch diff leads to the hunk, keeps the review, and tells when the branch moved', async ({
    quirkyPage: page
  }, testInfo) => {
    const repo = createReviewRepo()
    try {
      const worktreeId = await openRepo(page, repo)
      await turnOnAnalyzer(page)
      await openBranchDiff(page, repo, worktreeId)

      await test.step('the keyboard opens the list', async () => {
        await toggle(page).focus()
        await page.keyboard.press('Enter')
        await expect(list(page).getByRole('button', { name: SHOW_RETRY })).toBeVisible(COMPARED)
        await expect(change(list(page))).toContainText('No limit found')
        await expect(toggle(page)).toHaveAttribute('aria-expanded', 'true')
        await expectKeyboardIn(toggle(page))
        await capture(page, testInfo, 'review-behavior-branch')
      })

      const draft = page.locator('.quirky-diff-comment-draft-card textarea')
      await test.step('a step to the hunk leaves the keyboard and the comment alone', async () => {
        const line = diffLine(page, 'queue05 = 500')
        await line.scrollIntoViewIfNeeded()
        await line.hover({ position: { x: 4, y: 8 } })
        await page.locator('.quirky-diff-comment-add-btn:visible').click()
        await draft.fill(DRAFT)

        const next = list(page).getByRole('button', { name: 'Next change' })
        await next.focus()
        await page.keyboard.press('Enter')
        await expect(page.locator('.behavior-cited-line').first()).toBeInViewport()
        await expect(change(list(page))).toHaveAttribute('aria-current', 'true')
        await expectKeyboardIn(next)
        await expect(draft).toHaveValue(DRAFT)
        await capture(page, testInfo, 'review-behavior-hunk')
      })

      await test.step('the comment is added like any other', async () => {
        await page
          .locator('.quirky-diff-comment-draft-card button')
          .filter({ hasText: /add note/i })
          .click()
        await expect(
          page.locator('.quirky-diff-comment-card').filter({ hasText: DRAFT }).first()
        ).toBeVisible()
      })

      await test.step('after a force push the list says which versions it is about', async () => {
        git(repo, 'switch', '--discard-changes', '-C', 'feature', 'main')
        repo.write(
          RETRY_FILE,
          repo.read(RETRY_FILE).replace('MAX_ATTEMPTS = 3', 'MAX_ATTEMPTS = 5')
        )
        repo.write('src/queue.ts', numberedLines('queue', 5))
        git(repo, 'commit', '-am', 'try a little longer')
        await refreshBranch(page, worktreeId)
        await expect(list(page)).toContainText('The branch has changed since.')
        await expect(change(list(page))).toContainText('No limit found')
        await capture(page, testInfo, 'review-behavior-moved')
      })

      await test.step('the new versions start over, with the last comparison as history', async () => {
        await list(page).getByRole('button', { name: 'Open the latest changes' }).click()
        const earlier = list(page).getByRole('region', { name: 'Earlier comparison' })
        await expect(earlier).toContainText('Out of date.')
        const check = list(page).getByRole('button', { name: 'Check behavior', exact: true })
        await expect(check).toBeVisible()
        await expect(list(page)).not.toContainText('The branch has changed since.')
        await capture(page, testInfo, 'review-behavior-earlier')

        await check.click()
        await expect(earlier).toBeVisible()
      })

      await test.step('a force push during a comparison keeps its result off the new head', async () => {
        repo.write(
          RETRY_FILE,
          repo.read(RETRY_FILE).replace('MAX_ATTEMPTS = 5', 'MAX_ATTEMPTS = 7')
        )
        git(repo, 'commit', '--amend', '-am', 'try longer still')
        await refreshBranch(page, worktreeId)
        await expect(list(page)).toContainText('The branch has changed since.')
        await expect(change(list(page)).filter({ hasText: 'Limit 5' })).toBeVisible(COMPARED)
        await expect(list(page)).toContainText('The branch has changed since.')
      })

      await test.step('without the analyzer the diff is still there to review', async () => {
        await page.evaluate(
          (pluginKey) => window.api.plugins.setEnabled({ pluginKey, enabled: false }),
          BEHAVIOR_ANALYZER
        )
        git(repo, 'commit', '--amend', '-m', 'try longer')
        await refreshBranch(page, worktreeId)
        await expect(toggle(page)).toHaveCount(0)
        await expect(list(page)).toHaveCount(0)
        await expect(diffLine(page, 'queue05 = 500')).toBeVisible()
        await capture(page, testInfo, 'review-behavior-analyzer-absent')
      })
    } finally {
      repo.dispose()
    }
  })

  test('a merge request of the same commits shows the same change, also after a timeout', async ({
    electronApp,
    quirkyPage: page
  }, testInfo) => {
    const repo = createReviewRepo()
    try {
      const worktreeId = await openRepo(page, repo)
      await turnOnAnalyzer(page)
      await openMergeRequest(electronApp, page, repo)
      const dialog = page.getByRole('dialog')
      await dialog.getByRole('tab', { name: 'Files' }).click()
      const file = dialog.getByRole('group', { name: RETRY_FILE, exact: true })
      const changes = dialog.getByRole('region', { name: 'Behavioral changes', exact: true })

      await test.step('a comparison that timed out leaves the files as they are', async () => {
        await toggle(dialog).click()
        const again = changes.getByRole('button', { name: 'Check again' })
        await expect(again).toBeVisible()
        await expect(file).toContainText(LIMIT_LINE.trim())
        await expect(dialog.getByRole('button', { name: 'Merge', exact: true })).toBeVisible()
        await capture(page, testInfo, 'review-behavior-timed-out')

        await answerAgain(electronApp)
        await again.click()
        await expect(changes.getByRole('button', { name: SHOW_RETRY })).toBeVisible(COMPARED)
      })

      await test.step('its change leads to the line in the patch', async () => {
        const show = changes.getByRole('button', { name: SHOW_RETRY })
        await show.focus()
        await page.keyboard.press('Enter')
        const marked = file.locator('[aria-current="true"]')
        await expect(marked).toContainText(LIMIT_LINE.trim())
        await expect(marked).toBeInViewport()
        await expectKeyboardIn(show)
        await capture(page, testInfo, 'review-behavior-merge-request')
      })

      const ids = await comparedIds(page, repo, worktreeId)
      expect(ids.gitlab).not.toEqual([])
      expect(ids.gitlab).toEqual(ids.git)
    } finally {
      repo.dispose()
    }
  })
})

/** The files as GitLab sends them, and a host whose first comparison runs out of time. */
async function openMergeRequest(
  app: ElectronApplication,
  page: Page,
  repo: TurnChangesRepo
): Promise<void> {
  const patch = git(repo, 'diff', 'main', 'feature', '--', RETRY_FILE)
  const details: GitLabWorkItemDetails = {
    item: {
      id: 'e2e-mr-113',
      number: 113,
      type: 'mr',
      title: MR_TITLE,
      state: 'opened',
      url: 'https://gitlab.example.test/e2e/review/-/merge_requests/113',
      labels: [],
      updatedAt: '2026-10-02T01:00:00Z',
      author: 'e2e',
      mergeable: 'MERGEABLE'
    },
    body: '',
    comments: [],
    headSha: git(repo, 'rev-parse', 'feature'),
    baseSha: git(repo, 'rev-parse', 'main'),
    files: [
      {
        path: RETRY_FILE,
        status: 'modified',
        additions: 0,
        deletions: 1,
        isBinary: false,
        diff: patch.slice(patch.indexOf('@@'))
      }
    ]
  }
  await installRuntimeCallStubs(app)
  await app.evaluate((_electron, answer) => {
    const target: RuntimeCallStubGlobal = globalThis
    const stubs = target.__quirkyE2eRuntimeStubs ?? {}
    stubs['gitlab.workItemDetails'] = () => answer
    stubs['git.reviewBehavior'] = ({ start }) => ({
      version: 1,
      pinned: null,
      moved: false,
      behavior: start ? { state: 'unavailable', reason: 'failed' } : { state: 'idle' }
    })
  }, details)
  await page.evaluate(
    ({ repoPath, title }) => {
      const state = window.__store?.getState()
      const found = state?.repos.find(({ path }) => path === repoPath)
      if (!state || !found) {
        throw new Error('Fixture repository is not ready')
      }
      state.openTaskPage(
        {
          taskSource: 'gitlab',
          preselectedRepoId: found.id,
          openGitLabWorkItem: {
            id: 'e2e-mr-113',
            type: 'mr',
            number: 113,
            title,
            state: 'opened',
            repoId: found.id,
            url: 'https://gitlab.example.test/e2e/review/-/merge_requests/113',
            labels: [],
            updatedAt: '2026-10-02T01:00:00Z',
            author: 'e2e',
            projectRef: { host: 'gitlab.example.test', path: 'e2e/review' }
          }
        },
        { recordTasksInteraction: false }
      )
    },
    { repoPath: repo.path, title: MR_TITLE }
  )
}

/** Lets the real host answer again. */
async function answerAgain(app: ElectronApplication): Promise<void> {
  await app.evaluate(() => {
    const target: RuntimeCallStubGlobal = globalThis
    delete target.__quirkyE2eRuntimeStubs?.['git.reviewBehavior']
  })
}

/** What the host says about the same two commits as a merge request and as a local branch. */
async function comparedIds(
  page: Page,
  repo: TurnChangesRepo,
  worktreeId: string
): Promise<Record<'git' | 'gitlab', string[]>> {
  const read = (provider: 'git' | 'gitlab'): Promise<string[]> =>
    page.evaluate(
      async ({ params, repoPath, workspaceId }) => {
        const repoId = window.__store?.getState().repos.find(({ path }) => path === repoPath)?.id
        const reply = await window.api.runtime.call({
          method: 'git.reviewBehavior',
          params: {
            ...params,
            member: params.provider === 'git' ? { workspaceId } : { repoId }
          }
        })
        if (!reply.ok) {
          throw new Error(reply.error.message)
        }
        // SAFETY: the runtime under test answers this method with this shape; a wrong one fails below.
        const { behavior } = reply.result as {
          behavior: { review?: { changes: { id: string }[] } }
        }
        return (behavior.review?.changes ?? []).map(({ id }) => id)
      },
      {
        params: {
          provider,
          comparison: {
            mode: 'merge-base',
            base: git(repo, 'rev-parse', 'main'),
            head: git(repo, 'rev-parse', 'feature')
          },
          start: false,
          retry: false
        },
        repoPath: repo.path,
        workspaceId: worktreeId
      }
    )
  return { git: await read('git'), gitlab: await read('gitlab') }
}
