import { test, expect } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { getGitHubPRCacheKeyCandidates } from '../../src/shared/github/github-cache-key'
import type { PRInfo } from '../../src/shared/github/pull-request-types'

const REVIEW_NOTICE = "Agent reviews aren't checked here. Read the review before merging."

test('passing PR checks do not recommend merging before an agent review', async ({
  quirkyPage: page
}, testInfo) => {
  await waitForSessionReady(page)
  const worktreeId = await waitForActiveWorktree(page)
  const owner = await page.evaluate((worktreeId) => {
    const state = window.__store?.getState()
    const worktree = Object.values(state?.worktreesByRepo ?? {})
      .flat()
      .find((entry) => entry.id === worktreeId)
    const repo = state?.repos.find((entry) => entry.id === worktree?.repoId)
    if (!worktree || !repo) {
      throw new Error('Expected the seeded worktree and its repository')
    }
    return { repo, branch: worktree.branch.replace(/^refs\/heads\//, '') }
  }, worktreeId)
  const key = getGitHubPRCacheKeyCandidates(owner.repo, owner.branch)[0]
  const pr: PRInfo = {
    number: 41,
    title: 'WRK-27 Toggle game sound with M',
    state: 'open',
    url: 'https://github.com/zpyoung/workday-runewright/pull/41',
    checksStatus: 'success',
    mergeable: 'MERGEABLE',
    reviewDecision: null,
    headSha: 'reviewed-head',
    updatedAt: new Date().toISOString()
  }
  const publish = async (data: PRInfo): Promise<void> => {
    await page.evaluate(
      async ({ key, data }) => {
        const cache = await window.api.cache.getGitHub()
        cache.pr[key] = { data, fetchedAt: Date.now() + 60_000 }
        await window.api.cache.setGitHub({ cache })
      },
      { key, data }
    )
  }
  await publish(pr)
  await page.locator('[data-rail-tool="needs-you"]').click()
  const row = page.locator('[data-needs-you-update][data-item-kind="pr-ready"]')
  await expect(row.getByRole('button', { name: 'Checks passed on #41', exact: true })).toBeVisible()
  await expect(row.getByRole('img', { name: 'Checks passed', exact: true })).toBeVisible()
  await expect(row).not.toContainText('ready to merge')
  await row.getByRole('button', { name: 'Checks passed on #41', exact: true }).click()
  await expect(row.getByText(REVIEW_NOTICE, { exact: false })).toBeVisible()
  await expect(row.getByRole('button', { name: 'Go to PR' })).toBeVisible()
  await page.screenshot({
    path: testInfo.outputPath('appearance-screenshots/pr-checks-not-review.png')
  })

  await publish({ ...pr, reviewDecision: 'CHANGES_REQUESTED' })
  await expect(row).toHaveCount(0)
  const panel = page.getByTestId('needs-you-panel')
  await panel.getByRole('tab', { name: 'Recent', exact: true }).click()
  const recent = panel.locator('[data-needs-you-recent-row]').filter({ hasText: pr.title })
  await expect(recent).toHaveCount(1)
  await expect(recent).toContainText('Checks passed on #41')
  await expect(recent).toContainText('No longer needs attention')
  await expect(recent.locator('[data-needs-you-recent-origin]')).toContainText(
    owner.repo.displayName
  )
  await expect(recent).not.toContainText('Withdrawn')
  await page.screenshot({
    path: testInfo.outputPath('appearance-screenshots/recent-project-and-job.png')
  })
  await recent.getByRole('button', { name: /Checks passed on #41/ }).click()
  await expect(page.getByRole('heading', { name: pr.title, exact: true })).toBeVisible()
  await expect
    .poll(() =>
      page.evaluate(() => {
        const state = window.__store?.getState()
        return {
          view: state?.activeView,
          url: state?.taskPageData.openGitHubWorkItem?.url,
          repoId: state?.taskPageData.openGitHubWorkItem?.repoId
        }
      })
    )
    .toEqual({ view: 'tasks', url: pr.url, repoId: owner.repo.id })
})
