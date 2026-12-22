import type { ElectronApplication, Locator, Page } from '@stablyai/playwright-test'
import { test, expect } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'
import { githubProjectIdentityKey } from '../../src/shared/github/project-identity'
import { installRuntimeCallStubs, type RuntimeCallStubGlobal } from './helpers/runtime-call-stubs'
import type { GitHubProjectTable } from '../../src/shared/github/project-types'
import type { GitHubWorkItem, GitHubWorkItemDetails } from '../../src/shared/github/work-item-types'

const REPOSITORY = { owner: 'surface-proof', repo: 'widgets' }
const PR_TITLE = 'Render one pull request surface'
const ISSUE_TITLE = 'Issue detail keeps its own columns'
const project = {
  owner: 'surface-proof',
  ownerType: 'user',
  number: 1,
  host: 'github.com'
} as const

function projectRow(
  itemType: 'ISSUE' | 'PULL_REQUEST',
  number: number,
  title: string
): GitHubProjectTable['rows'][number] {
  const kind = itemType === 'ISSUE' ? 'issues' : 'pull'
  return {
    id: `row-${number}`,
    itemType,
    updatedAt: '2026-12-21T00:00:00Z',
    position: number,
    content: {
      title,
      number,
      body: null,
      url: `https://github.com/surface-proof/widgets/${kind}/${number}`,
      state: 'OPEN',
      stateReason: null,
      isDraft: null,
      repository: 'surface-proof/widgets',
      labels: [],
      parentIssue: null,
      issueType: null,
      assignees: []
    },
    fieldValuesByFieldId: {
      status: {
        kind: 'single-select',
        fieldId: 'status',
        optionId: 'todo',
        name: 'Todo',
        color: 'GREEN'
      }
    }
  }
}

const table: GitHubProjectTable = {
  project: {
    ...project,
    id: 'project',
    title: 'Surface verification',
    url: 'https://github.com/users/surface-proof/projects/1'
  },
  selectedView: {
    id: 'view',
    number: 1,
    name: 'Board',
    layout: 'BOARD_LAYOUT',
    filter: '',
    fields: [],
    groupByFields: [],
    sortByFields: [],
    verticalGroupByFields: [
      {
        id: 'status',
        name: 'Status',
        kind: 'single-select',
        dataType: 'SINGLE_SELECT',
        options: [{ id: 'todo', name: 'Todo', color: 'GREEN' }]
      }
    ]
  },
  rows: [projectRow('PULL_REQUEST', 73, PR_TITLE), projectRow('ISSUE', 12, ISSUE_TITLE)],
  totalCount: 2,
  parentFieldDropped: false
}

async function installGitHubFixture(app: ElectronApplication): Promise<void> {
  await installRuntimeCallStubs(app)
  await app.evaluate(
    (_electron, { table, repository, prTitle, issueTitle }) => {
      const comment = {
        id: 501,
        author: 'reviewer',
        authorAvatarUrl: '',
        body: 'Checked the shared conversation.',
        createdAt: '2026-12-21T00:00:00Z',
        url: 'https://github.com/surface-proof/widgets/pull/73#issuecomment-501'
      }
      const details = (type: 'issue' | 'pr'): GitHubWorkItemDetails => ({
        item: {
          id: `${type}-detail`,
          type,
          number: type === 'pr' ? 73 : 12,
          title: type === 'pr' ? prTitle : issueTitle,
          url: `https://github.com/surface-proof/widgets/${type === 'pr' ? 'pull/73' : 'issues/12'}`,
          state: 'open',
          labels: [],
          updatedAt: '2026-12-21T00:00:00Z',
          author: 'octo',
          ...(type === 'pr' ? { branchName: 'surface-head', baseRefName: 'surface-base' } : {})
        },
        body: `Body of the ${type}.`,
        comments: [comment],
        ...(type === 'pr'
          ? {
              headSha: 'b'.repeat(40),
              baseSha: 'a'.repeat(40),
              files: [],
              checks: [{ name: 'unit', status: 'completed', conclusion: 'success', url: null }]
            }
          : {
              assignees: ['octo'],
              timelineItems: [
                {
                  id: 'reopened-1',
                  event: 'reopened',
                  actor: 'maintainer',
                  actorAvatarUrl: '',
                  createdAt: '2026-12-21T01:00:00Z'
                }
              ]
            })
      })
      const stubs = (globalThis as RuntimeCallStubGlobal).__quirkyE2eRuntimeStubs!
      stubs['github.repoSlug'] = () => repository
      stubs['github.project.listViews'] = () => ({ ok: true, views: [table.selectedView] })
      stubs['github.project.viewTable'] = () => ({ ok: true, data: table })
      stubs['github.workItemDetails'] = (params) => details(params.type === 'pr' ? 'pr' : 'issue')
    },
    { table, repository: REPOSITORY, prTitle: PR_TITLE, issueTitle: ISSUE_TITLE }
  )
}

async function openProjectBoard(page: Page, repoPath: string): Promise<string> {
  const repoId = await page.evaluate(
    ({ project, identity, repoPath }) => {
      const store = window.__store!
      const state = store.getState()
      const repo = state.repos.find((candidate) => candidate.path === repoPath)
      if (!repo || !state.settings) {
        throw new Error('Seeded repository or settings are missing')
      }
      store.setState({
        repos: state.repos.map((candidate) =>
          candidate.id === repo.id
            ? {
                ...candidate,
                gitRemoteIdentity: {
                  canonicalKey: 'github.com/surface-proof/widgets',
                  remoteName: 'origin',
                  remoteUrl: 'https://github.com/surface-proof/widgets.git'
                }
              }
            : candidate
        ),
        settings: {
          ...state.settings,
          defaultTaskSource: 'github',
          defaultRepoSelection: [repo.id],
          githubProjects: {
            pinned: [],
            recent: [],
            activeProject: project,
            lastViewByProject: { [identity]: { viewId: 'view' } }
          }
        },
        taskResumeState: { githubMode: 'project' }
      })
      return repo.id
    },
    { project, identity: githubProjectIdentityKey(project), repoPath }
  )
  await page.getByRole('button', { name: 'Tasks', exact: true }).click()
  await page.getByRole('button', { name: 'Projects', exact: true }).click()
  return repoId
}

/** Everything a pull request offers, wherever it was opened from. */
async function expectPullRequestSurface(surface: Locator): Promise<void> {
  await expect(surface.getByRole('heading', { name: PR_TITLE })).toBeVisible()
  await expect(surface.getByText('Body of the pr.')).toBeVisible()
  await expect(surface.getByText('surface-base', { exact: true })).toBeVisible()
  await expect(surface.getByText('surface-head', { exact: true })).toBeVisible()
  await expect(surface.getByText('Checked the shared conversation.')).toBeVisible()
  await expect(surface.getByRole('button', { name: 'Start workspace from PR' })).toBeVisible()
  await expect(surface.getByRole('button', { name: 'Close pull request' })).toBeVisible()
  await expect(surface.getByRole('button', { name: 'Copy GitHub link' })).toBeVisible()
  await expect(surface.getByRole('button', { name: 'Edit assignees' })).toBeVisible()
  await surface.getByRole('tab', { name: /^Checks/ }).click()
  await expect(surface.getByRole('button', { name: /unit/ })).toBeVisible()
  await surface.getByRole('tab', { name: /^Files changed/ }).click()
  await expect(surface.getByText('No files changed.')).toBeVisible()
  await surface.getByRole('tab', { name: 'Conversation' }).click()
}

test('a pull request offers the same surface from a Project view and from Tasks', async ({
  quirkyPage,
  electronApp,
  seededRepoPath
}, testInfo) => {
  await waitForSessionReady(quirkyPage)
  await installGitHubFixture(electronApp)
  const repoId = await openProjectBoard(quirkyPage, seededRepoPath)

  await quirkyPage.getByRole('button', { name: PR_TITLE }).click()
  const dialog = quirkyPage.getByTestId('github-item-detail')
  await expectPullRequestSurface(dialog)
  await expect(dialog.locator('.github-markdown-composer')).toBeVisible()
  await expect(dialog.getByRole('region', { name: 'PR Sitter' })).toHaveCount(0)
  await quirkyPage.screenshot({
    path: testInfo.outputPath('appearance-screenshots', 'project-pull-request.png')
  })
  await dialog.getByRole('button', { name: 'Project view' }).click()
  await expect(quirkyPage.getByRole('button', { name: ISSUE_TITLE })).toBeVisible()

  await quirkyPage.evaluate(
    ({ repoId, title }) => {
      const item: GitHubWorkItem = {
        id: 'tasks-pr-73',
        type: 'pr',
        number: 73,
        title,
        repoId,
        url: 'https://github.com/surface-proof/widgets/pull/73',
        state: 'open',
        labels: [],
        updatedAt: '2026-12-21T00:00:00Z',
        author: 'octo'
      }
      window
        .__store!.getState()
        .openTaskPage(
          { taskSource: 'github', preselectedRepoId: repoId, openGitHubWorkItem: item },
          { recordTasksInteraction: false }
        )
    },
    { repoId, title: PR_TITLE }
  )
  await expect(dialog).toHaveCount(0)
  await expectPullRequestSurface(quirkyPage.locator('body'))
  await expect(quirkyPage.locator('.github-markdown-composer')).toHaveCount(0)
  await expect(quirkyPage.getByRole('region', { name: 'PR Sitter' })).toBeVisible()
  await quirkyPage.screenshot({
    path: testInfo.outputPath('appearance-screenshots', 'tasks-pull-request.png')
  })
})

test('an issue keeps its property columns, timeline and rich comment editor', async ({
  quirkyPage,
  electronApp,
  seededRepoPath
}, testInfo) => {
  await waitForSessionReady(quirkyPage)
  await installGitHubFixture(electronApp)
  await openProjectBoard(quirkyPage, seededRepoPath)

  await quirkyPage.getByRole('button', { name: ISSUE_TITLE }).click()
  const detail = quirkyPage.getByTestId('github-item-detail')
  await expect(detail.getByRole('heading', { name: ISSUE_TITLE })).toBeVisible()
  await expect(detail.getByRole('button', { name: 'Start workspace from issue' })).toBeVisible()
  await expect(detail.getByText('Checked the shared conversation.')).toBeVisible()
  await expect(detail.getByText('reopened this')).toBeVisible()
  await expect(detail.getByRole('button', { name: 'Edit labels' })).toBeVisible()
  await expect(detail.getByRole('tab', { name: /^Checks/ })).toHaveCount(0)
  await expect(detail.locator('.github-markdown-composer')).toBeVisible()
  await detail.getByRole('button', { name: 'Open', exact: true }).click()
  await quirkyPage.getByRole('button', { name: 'Close as duplicate' }).click()
  const search = quirkyPage.getByPlaceholder('Search issues')
  await search.fill('12')
  await search.press('Enter')
  await expect(search).toHaveAttribute('aria-invalid', 'true')
  await quirkyPage.keyboard.press('Escape')
  await quirkyPage.screenshot({
    path: testInfo.outputPath('appearance-screenshots', 'project-issue.png')
  })
})
