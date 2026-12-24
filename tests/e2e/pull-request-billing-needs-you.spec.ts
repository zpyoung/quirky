import type { Locator } from '@playwright/test'
import { test, expect } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { getGitHubPRCacheKeyCandidates } from '../../src/shared/github/github-cache-key'
import type { PRInfo } from '../../src/shared/github/pull-request-types'

const BILLING_REASON =
  "The job was not started because recent account payments have failed or your spending limit needs to be increased. Please check the 'Billing & plans' section in your settings"

// the narrow avatar panel once drew Go to PR on top of the origin names
async function expectActionsClearOfOrigin(rows: Locator): Promise<void> {
  const all = await rows.filter({ visible: true }).all()
  expect(all.length).toBeGreaterThan(0)
  for (const row of all) {
    const origin = await row.locator('[data-needs-you-origin]').boundingBox()
    const actions = await row.locator('[data-needs-you-row-actions]').boundingBox()
    if (!origin || !actions) {
      throw new Error('Expected a visible origin line and row actions')
    }
    expect(origin.x + origin.width).toBeLessThanOrEqual(actions.x)
  }
}

test('GitHub billing blockers need you rather than another agent', async ({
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
    number: 36,
    title: 'Fix remove inside the target and honor the tracked remote',
    state: 'open',
    url: 'https://github.com/example/pando/pull/36',
    checksStatus: 'failure',
    mergeable: 'MERGEABLE',
    headSha: 'billing-blocked-head',
    updatedAt: new Date().toISOString()
  }
  let fetchedAt = Date.now() + 60_000
  const publish = async (data: PRInfo): Promise<void> => {
    fetchedAt++
    await page.evaluate(
      async ({ key, data, fetchedAt }) => {
        const cache = await window.api.cache.getGitHub()
        cache.pr[key] = { data, fetchedAt }
        await window.api.cache.setGitHub({ cache })
      },
      { key, data, fetchedAt }
    )
  }
  await publish(pr)
  await page.locator('[data-rail-tool="needs-you"]').click()
  const update = page.locator('[data-needs-you-update][data-item-kind="ci-failing"]')
  await expect(update).toContainText('Checks failing on #36')
  await expect(page.getByRole('button', { name: 'Nothing needs you', exact: true })).toBeVisible()

  await publish({ ...pr, checksAccountBlocker: BILLING_REASON })
  const blocker = page.locator('[data-needs-you-row][data-item-kind="ci-failing"]')
  await expect(blocker).toContainText('GitHub payment or spending limit blocks #36')
  await expect(update).toHaveCount(0)
  await expect(page.getByRole('button', { name: '1 needs you', exact: true })).toBeVisible()
  await expectActionsClearOfOrigin(blocker)
  await blocker
    .getByRole('button', { name: 'GitHub payment or spending limit blocks #36', exact: true })
    .click()
  await expect(blocker.getByText(BILLING_REASON, { exact: false })).toBeVisible()
  await expect(blocker.getByRole('button', { name: 'Go to PR' }).first()).toBeVisible()
  await expect(blocker.getByRole('button', { name: 'Ask an agent to fix' })).toHaveCount(0)
  await expectActionsClearOfOrigin(blocker.and(page.locator('[data-expanded="true"]')))
  await page.screenshot({
    path: testInfo.outputPath('appearance-screenshots/pr-billing-needs-you.png')
  })

  await publish({ ...pr, checksStatus: 'pending' })
  await expect(page.getByRole('button', { name: 'Nothing needs you', exact: true })).toBeVisible()
})
