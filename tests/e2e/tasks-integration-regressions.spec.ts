import type { Page } from '@stablyai/playwright-test'
import { expect, test } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { installRuntimeCallStubs, type RuntimeCallStubGlobal } from './helpers/runtime-call-stubs'

async function openFixtureTasks(page: Page, provider: 'github' | 'gitlab'): Promise<void> {
  await waitForSessionReady(page)
  await waitForActiveWorktree(page)
  await page.evaluate(async (provider) => {
    const store = window.__store
    const state = store?.getState()
    if (!store || !state?.settings) {
      throw new Error('Tasks fixture requires initialized settings')
    }
    const repo = state.repos.find(({ kind }) => kind !== 'folder')
    if (!repo) {
      throw new Error('Tasks fixture requires a Git repository')
    }
    store.setState({
      repos: state.repos.map((candidate) =>
        candidate.id === repo.id
          ? { ...candidate, upstream: { owner: 'saved-upstream', repo: 'widget' } }
          : candidate
      ),
      settings: {
        ...state.settings,
        uiLanguage: 'en',
        activeRuntimeEnvironmentId: null,
        defaultTaskSource: provider,
        defaultTaskViewPreset: 'issues',
        visibleTaskProviders: [provider]
      },
      taskResumeState: {
        ...state.taskResumeState,
        githubMode: 'items',
        githubItemsPreset: 'issues',
        githubItemsQuery: 'is:issue is:open'
      }
    })
    await state.refreshPreflightStatus({ force: true })
    store.getState().openTaskPage({ taskSource: provider, preselectedRepoId: repo.id })
  }, provider)
  await expect(page.getByRole('heading', { name: 'Tasks', exact: true })).toBeVisible()
}

const READY = {
  git: { installed: true },
  gh: { installed: true, authenticated: true },
  glab: { installed: true, authenticated: true }
}

test('GitLab todos distinguish a failed load from empty while merge requests can continue without totals', async ({
  quirkyPage,
  electronApp
}) => {
  await installRuntimeCallStubs(electronApp)
  await electronApp.evaluate(({ ipcMain }, ready) => {
    const stubs = (globalThis as RuntimeCallStubGlobal).__quirkyE2eRuntimeStubs!
    ipcMain.removeHandler('preflight:check')
    ipcMain.handle('preflight:check', () => ready)
    let remainingFailures = 1
    stubs['gitlab.todos'] = () => {
      if (remainingFailures-- > 0) {
        throw new Error('GitLab fixture is signed out')
      }
      return []
    }
    stubs['gitlab.listMRs'] = (params) => {
      const page = Number(params.page ?? 1)
      const perPage = Number(params.perPage ?? 50)
      return {
        items: Array.from({ length: page === 1 ? perPage : 1 }, (_, index) => {
          const number = 1 + index + (page - 1) * perPage
          return {
            id: `mr-${number}`,
            type: 'mr',
            number,
            title: `Fixture merge request ${number}`,
            state: 'opened',
            url: `https://gitlab.example.test/group/widget/-/merge_requests/${number}`,
            labels: [],
            updatedAt: '2026-12-10T00:00:00Z',
            author: null
          }
        }),
        page,
        perPage,
        totalPages: 2,
        totalCount: 0
      }
    }
  }, READY)
  await openFixtureTasks(quirkyPage, 'gitlab')

  await quirkyPage.getByRole('button', { name: 'My Todos', exact: true }).click()
  const caughtUp = quirkyPage.getByText('No pending todos. You’re all caught up!')
  await expect(
    quirkyPage.getByRole('alert').filter({ hasText: 'Could not load GitLab todos' })
  ).toBeVisible()
  await expect(caughtUp).toHaveCount(0)
  await quirkyPage.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect(caughtUp).toBeVisible()

  await quirkyPage.getByRole('button', { name: 'MRs', exact: true }).click()
  const first = quirkyPage.getByText('Fixture merge request 1', { exact: true })
  const last = quirkyPage.getByText('Fixture merge request 51', { exact: true })
  const loadMore = quirkyPage.getByRole('button', { name: 'Load more', exact: true })
  await expect(first).toBeVisible()
  await expect(last).toHaveCount(0)
  await loadMore.click()
  await expect(last).toBeAttached()
  await expect(first).toBeAttached()
  await expect(loadMore).toHaveCount(0)
})

test('GitHub Tasks identifies the repository that supplied the active tab', async ({
  quirkyPage,
  electronApp
}) => {
  await installRuntimeCallStubs(electronApp)
  await electronApp.evaluate(({ ipcMain }, ready) => {
    const stubs = (globalThis as RuntimeCallStubGlobal).__quirkyE2eRuntimeStubs!
    ipcMain.removeHandler('preflight:check')
    ipcMain.handle('preflight:check', () => ready)
    ipcMain.removeHandler('gh:viewer')
    ipcMain.handle('gh:viewer', () => null)
    stubs['github.countWorkItems'] = () => 1
    stubs['github.prChecks'] = () => []
    const fork = { owner: 'fixture-fork', repo: 'widget' }
    const upstream = { owner: 'saved-upstream', repo: 'widget' }
    stubs['github.listWorkItems'] = ({ query }) => {
      const pr = String(query ?? '').includes('is:pr')
      return {
        items: [
          {
            id: pr ? 'pr:1' : 'issue:1',
            type: pr ? 'pr' : 'issue',
            number: 1,
            title: pr ? 'Fixture upstream pull request' : 'Fixture fork issue',
            state: 'open',
            url: `https://github.com/${pr ? upstream.owner : fork.owner}/widget/${pr ? 'pull' : 'issues'}/1`,
            labels: [],
            updatedAt: '2026-12-10T00:00:00Z',
            author: null
          }
        ],
        sources: { issues: fork, prs: upstream, originCandidate: fork, upstreamCandidate: upstream }
      }
    }
  }, READY)
  await openFixtureTasks(quirkyPage, 'github')

  await expect(quirkyPage.getByText('Fixture fork issue', { exact: true })).toBeVisible()
  await expect(quirkyPage.getByText(/GitHub.*fixture-fork\/widget/)).toBeVisible()
  await expect(
    quirkyPage.getByRole('button', { name: 'Open fixture-fork/widget in GitHub' })
  ).toBeEnabled()
  await expect(
    quirkyPage.getByRole('button', { name: 'Open saved-upstream/widget in GitHub' })
  ).toHaveCount(0)

  await quirkyPage.getByRole('button', { name: 'PRs', exact: true }).click()
  await expect(quirkyPage.getByText('Fixture upstream pull request', { exact: true })).toBeVisible()
  await expect(quirkyPage.getByText(/GitHub.*saved-upstream\/widget/)).toBeVisible()
  await expect(
    quirkyPage.getByRole('button', { name: 'Open saved-upstream/widget in GitHub' })
  ).toBeEnabled()
  await expect(quirkyPage.getByText('Fixture fork issue', { exact: true })).toHaveCount(0)
})
