import { test, expect } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'
import { installRuntimeCallStubs, type RuntimeCallStubGlobal } from './helpers/runtime-call-stubs'
import type { GitHubWorkItem, GitHubWorkItemDetails } from '../../src/shared/github/work-item-types'
import type { PRCheckDetail } from '../../src/shared/github/check-types'

const pandoChecks = [
  'Validate / Node 22.x',
  'Validate / Node 24.x',
  'Validate / Node 26.x',
  'macOS unit tests / Node 22',
  'Workflow lint',
  'Build and package smoke',
  'Docker E2E',
  'CI summary'
]
const observations = [
  {
    repo: 'workday-pando',
    number: 13,
    title: 'WRK4-2 Sort pando list by last use',
    names: pandoChecks,
    pending: 'Docker E2E'
  },
  {
    repo: 'workday-pando',
    number: 15,
    title: 'WRK4-4: Find worktrees by part of a name or branch',
    names: pandoChecks,
    pending: 'Docker E2E'
  },
  {
    repo: 'workday-runewright',
    number: 10,
    title: 'WRK-5: Delete saved layouts and confirm loads over unsaved maps',
    names: ['Browser tests', 'Lint, types and web build', 'Unit tests'],
    pending: 'Browser tests'
  }
]

for (const observed of observations) {
  test(`${observed.repo} #${observed.number} keeps Conversation checks and state current`, async ({
    quirkyPage: page,
    electronApp,
    seededRepoPath
  }, testInfo) => {
    await waitForSessionReady(page)
    await page.clock.install()
    await installRuntimeCallStubs(electronApp)
    const repoId = await page.evaluate((repoPath) => {
      const repo = window.__store!.getState().repos.find((candidate) => candidate.path === repoPath)
      if (!repo) {
        throw new Error('Missing seeded repository')
      }
      return repo.id
    }, seededRepoPath)
    const item: GitHubWorkItem = {
      id: `${observed.repo}:${observed.number}`,
      repoId,
      type: 'pr',
      number: observed.number,
      title: observed.title,
      url: `https://github.com/zpyoung/${observed.repo}/pull/${observed.number}`,
      state: 'open',
      labels: [],
      updatedAt: '2026-12-23T01:00:00Z',
      author: 'zpyoung',
      baseRefName: 'main',
      branchName:
        observed.number === 10 ? 'wrk-5-delete-a-layout-and-ask' : 'wrk4-4-find-a-worktree-by-part'
    }
    const passing: PRCheckDetail[] = observed.names.map((name) => ({
      name,
      status: 'completed',
      conclusion: 'success',
      url: null
    }))
    const pending = passing
      .filter((check) => observed.number === 10 || check.name !== 'CI summary')
      .map((check): PRCheckDetail =>
        check.name === observed.pending
          ? { ...check, status: 'in_progress', conclusion: null }
          : check
      )
    const details: GitHubWorkItemDetails = {
      item,
      body: observed.title,
      comments: [],
      checks: pending,
      files: [],
      headSha: 'b'.repeat(40)
    }
    const publish = async (details: GitHubWorkItemDetails, hold = false): Promise<void> => {
      await electronApp.evaluate(
        (_electron, { details, hold }) => {
          // SAFETY: installRuntimeCallStubs installs this main-process test registry.
          const stubs = (globalThis as RuntimeCallStubGlobal).__quirkyE2eRuntimeStubs!
          if (hold) {
            const pending = new Promise<GitHubWorkItemDetails>((resolve) => {
              stubs['test.releaseDetails'] = () => resolve(details)
            })
            stubs['github.workItemDetails'] = () => pending
          } else {
            stubs['github.workItemDetails'] = () => details
          }
        },
        { details, hold }
      )
    }
    const open = async (item: GitHubWorkItem): Promise<void> => {
      await page.evaluate(
        ({ item, repoId }) => {
          window
            .__store!.getState()
            .openTaskPage(
              { taskSource: 'github', preselectedRepoId: repoId, openGitHubWorkItem: item },
              { recordTasksInteraction: false }
            )
        },
        { item, repoId }
      )
    }
    await publish(details)
    await open(item)
    const conversation = page.getByRole('tabpanel', { name: 'Conversation', exact: true })
    await expect(conversation.getByText('1 check pending', { exact: true })).toBeVisible()
    await expect(
      conversation.getByRole('button', { name: `${observed.pending} In progress`, exact: true })
    ).toBeVisible()

    const nextState = observed.number === 13 ? 'open' : 'merged'
    const updated: GitHubWorkItemDetails = {
      ...details,
      item: {
        ...item,
        state: nextState,
        updatedAt: observed.number === 13 ? item.updatedAt : '2026-12-23T01:08:00Z'
      },
      checks: passing
    }
    await page.getByRole('button', { name: 'Pull requests', exact: true }).click()
    await expect(conversation).toHaveCount(0)
    if (observed.number === 13) {
      await page.clock.fastForward(30_001)
      await publish(updated, true)
      await open(item)
      await expect(conversation.getByText('Refreshing…', { exact: true })).toBeVisible()
      await expect(conversation.getByText('1 check pending', { exact: true })).toHaveCount(0)
      await electronApp.evaluate(() => {
        // SAFETY: publish installed this main-process test registry and release callback.
        const stubs = (globalThis as RuntimeCallStubGlobal).__quirkyE2eRuntimeStubs!
        stubs['test.releaseDetails']({})
      })
    } else {
      await publish(updated)
      await open({ ...updated.item, repoId })
    }
    await expect(conversation.getByText('All checks passing', { exact: true })).toBeVisible()
    if (nextState === 'merged') {
      await expect(page.getByRole('button', { name: 'Merged', exact: true })).toBeVisible()
    }
    await page.getByRole('tab', { name: `Checks ${passing.length}`, exact: true }).click()
    await expect(
      page
        .getByRole('tabpanel', { name: /^Checks/ })
        .getByText('All checks passing', { exact: true })
    ).toBeVisible()
    await page.getByRole('tab', { name: 'Conversation', exact: true }).click()
    await expect(conversation.getByText('All checks passing', { exact: true })).toBeVisible()
    await page.screenshot({
      path: testInfo.outputPath(
        'appearance-screenshots',
        `${observed.repo}-${observed.number}-current.png`
      )
    })

    if (observed.number === 13) {
      await publish(details)
      await conversation.getByRole('button', { name: 'Refresh checks', exact: true }).click()
      await expect(conversation.getByText('1 check pending', { exact: true })).toBeVisible()
      await publish(updated)
      await conversation.getByRole('button', { name: 'Refresh checks', exact: true }).click()
      await expect(conversation.getByText('All checks passing', { exact: true })).toBeVisible()
    }
  })
}
