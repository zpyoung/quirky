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
    number: 42,
    title: 'Limit paid searches to two calls at once',
    state: 'open',
    url: 'https://github.com/example/shopscout/pull/42',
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
  await expect(row.getByRole('button', { name: 'Checks passed on #42', exact: true })).toBeVisible()
  await expect(row.getByRole('img', { name: 'Checks passed', exact: true })).toBeVisible()
  await expect(row).not.toContainText('ready to merge')
  await row.getByRole('button', { name: 'Checks passed on #42', exact: true }).click()
  await expect(row.getByText(REVIEW_NOTICE, { exact: false })).toBeVisible()
  await expect(row.getByRole('button', { name: 'Go to PR' })).toBeVisible()
  await page.screenshot({
    path: testInfo.outputPath('appearance-screenshots/pr-checks-not-review.png')
  })

  await publish({ ...pr, reviewDecision: 'CHANGES_REQUESTED' })
  await expect(row).toHaveCount(0)
})
