import { useId } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import TaskPage from '@/components/task-page/TaskPage'
import { RailPageModeProvider } from '@/components/rail-page/rail-page-mode'
import { applyWorktreeNavViewEntry } from '@/lib/worktree-nav-view-history-replay'
import { setWorktreeNavViewActivator } from '@/store/slices/worktree-nav-history'
import { getDefaultSettings } from '../../../src/shared/constants'
import { PER_REPO_FETCH_LIMIT } from '../../../src/shared/work-items'
import type {
  ListWorkItemsResult,
  GitHubWorkItem
} from '../../../src/shared/github/work-item-types'
import { storyEnvironment } from '../environment'
import {
  issue,
  issueDetails,
  mountGitHubFixture,
  pullRequest,
  storyRepo,
  useGitHubFixture,
  workItems
} from './github-data'

const meta = { title: 'Tasks/GitHub', parameters: { layout: 'fullscreen' } } satisfies Meta
export default meta

type Story = StoryObj<typeof meta>
type Scenario =
  | 'issues'
  | 'prs'
  | 'merged'
  | 'empty'
  | 'busy'
  | 'paging'
  | 'retry'
  | 'create'
  | 'detail'
  | 'filters'
  | 'no-projects'
const firstTitle = 'Keep filter selections on reload'
const secondPageTitle = 'Document project keyboard shortcuts'
const createdTitle = 'Show project shortcuts in Tasks'

function GitHubTasks({ scenario }: { scenario: Scenario }) {
  const mountId = useId()
  const { ready, lifetime } = useGitHubFixture(() => {
    const repo = storyRepo(`${scenario}-${mountId}`)
    const firstItem = issue(repo.id)
    const pr = pullRequest(repo.id)
    const merged: GitHubWorkItem = {
      ...pullRequest(repo.id, 83, 'Keep archived projects out of search'),
      state: 'merged'
    }
    const createdDefault = issue(repo.id, 108, createdTitle)
    let created: GitHubWorkItem | null = null
    let createdBody = ''
    let firstRequest = true
    const rows =
      scenario === 'paging'
        ? [
            firstItem,
            ...Array.from({ length: PER_REPO_FETCH_LIMIT - 1 }, (_, index) =>
              issue(repo.id, 200 + index, `Release checklist item ${index + 1}`)
            )
          ]
        : [firstItem]
    const pending = new Promise<never>(() => undefined)
    const emptyQuery = /assignee:@me|label:"?documentation|unmatched/
    const teardown = mountGitHubFixture(
      {
        'github.listWorkItems': ({ query, page }): ListWorkItemsResult<GitHubWorkItem> => {
          if (scenario === 'retry' && firstRequest) {
            firstRequest = false
            return {
              ...workItems([]),
              errors: {
                issues: {
                  type: 'permission_denied',
                  message: 'The project account cannot read issues.'
                }
              }
            }
          }
          if (scenario === 'empty' || (typeof query === 'string' && emptyQuery.test(query))) {
            return workItems([])
          }
          if (typeof query === 'string' && query.includes('is:pr')) {
            return workItems([query.includes('is:merged') ? merged : pr])
          }
          if (scenario === 'paging' && typeof page === 'number' && page > 1) {
            return workItems([issue(repo.id, 108, secondPageTitle)])
          }
          return workItems(created ? [created, ...rows] : rows)
        },
        'github.countWorkItems': ({ query }) => {
          if (scenario === 'empty' || (typeof query === 'string' && emptyQuery.test(query))) {
            return 0
          }
          return scenario === 'paging' ? rows.length + 1 : 1
        },
        'github.workItemDetails': ({ number }) =>
          created && number === created.number
            ? issueDetails(created, createdBody)
            : issueDetails(firstItem),
        'github.workItem': () => created,
        'github.createIssue': ({ title, body }) => {
          created = { ...createdDefault, title: typeof title === 'string' ? title : createdTitle }
          createdBody = typeof body === 'string' ? body : ''
          return { ok: true, number: created.number, url: created.url }
        },
        'github.listLabels': () => ['enhancement', 'documentation'],
        'github.listAssignableUsers': () => [],
        'github.project.listLabelsBySlug': () => ({
          ok: true,
          labels: ['enhancement', 'documentation']
        }),
        'github.project.listAssignableUsersBySlug': () => ({ ok: true, users: [] }),
        'github.prChecks': () => []
      },
      {
        repos: scenario === 'no-projects' ? [] : [repo],
        activeView: 'tasks',
        settings: {
          ...getDefaultSettings('/storybook'),
          defaultTaskSource: 'github',
          visibleTaskProviders: ['github']
        },
        taskPageData: { taskSource: 'github', preselectedRepoId: repo.id },
        taskResumeState:
          scenario === 'merged'
            ? { githubItemsPreset: null, githubItemsQuery: 'is:pr is:merged' }
            : { githubItemsPreset: scenario === 'prs' ? 'prs' : 'issues' },
        taskListPosition: null,
        githubTaskDrawerWorkItem: null,
        worktreeNavHistory: ['tasks'],
        worktreeNavHistoryIndex: 0,
        persistedUIReady: true,
        newIssueDraft: null,
        workItemsCache: {},
        checksCache: {},
        featureInteractions: {},
        ...(scenario === 'busy' ? { fetchWorkItemsAcrossRepos: () => pending } : {}),
        refreshPreflightStatus: async () => undefined,
        checkLinearConnection: async () => undefined,
        checkJiraConnection: async () => undefined
      }
    )
    if (scenario !== 'detail') {
      return teardown
    }

    // TaskPage runs without the app shell that normally registers view history replay.
    setWorktreeNavViewActivator(applyWorktreeNavViewEntry)
    return () => {
      setWorktreeNavViewActivator(null)
      teardown()
    }
  })
  return (
    <div className="flex h-screen min-h-0 w-full bg-background">
      {ready && (
        <RailPageModeProvider value>
          <TaskPage />
        </RailPageModeProvider>
      )}
      {lifetime}
    </div>
  )
}

export const Issues: Story = {
  render: (_, { globals }) => {
    const { data } = storyEnvironment(globals)
    return (
      <GitHubTasks
        key={data}
        scenario={
          data === 'empty'
            ? 'empty'
            : data === 'overloaded'
              ? 'paging'
              : data === 'error'
                ? 'retry'
                : 'issues'
        }
      />
    )
  },
  async play({ canvas, globals }) {
    if (storyEnvironment(globals).data === 'typical') {
      await expect(await canvas.findByText(firstTitle)).toBeVisible()
      await expect(
        within(canvas.getByRole('main')).getByRole('heading', { name: 'Tasks' })
      ).toBeVisible()
    }
  }
}

export const PullRequests: Story = {
  render: () => <GitHubTasks scenario="prs" />,
  async play({ canvas }) {
    await expect(await canvas.findByText('Remember the active project view')).toBeVisible()
    await expect(canvas.getByPlaceholderText('Search GitHub PRs...')).toBeVisible()
  }
}

export const MergedPullRequests: Story = {
  render: () => <GitHubTasks scenario="merged" />,
  async play({ canvas, userEvent }) {
    await expect(await canvas.findByText('Keep archived projects out of search')).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Merged', pressed: true })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    await userEvent.click(canvas.getByRole('button', { name: 'Open', pressed: false }))
    await expect(await canvas.findByText('Remember the active project view')).toBeVisible()
  }
}

export const Empty: Story = {
  render: () => <GitHubTasks scenario="empty" />,
  async play({ canvas }) {
    await expect(await canvas.findByText('No matching GitHub work')).toBeVisible()
  }
}

export const NoProjects: Story = {
  render: () => <GitHubTasks scenario="no-projects" />,
  async play({ canvas }) {
    await expect(await canvas.findByText('No project sources selected')).toBeVisible()
  }
}

export const Loading: Story = {
  render: () => <GitHubTasks scenario="busy" />,
  async play({ canvas }) {
    await expect(
      await canvas.findByRole('button', { name: 'Refreshing GitHub work' })
    ).toBeDisabled()
  }
}

export const Pagination: Story = {
  render: () => <GitHubTasks scenario="paging" />,
  async play({ canvas, userEvent }) {
    await expect(await canvas.findByText(firstTitle)).toBeVisible()
    await userEvent.click(await canvas.findByRole('button', { name: 'Next page' }))
    await expect(await canvas.findByText(secondPageTitle)).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Page 2' })).toHaveAttribute(
      'aria-current',
      'page'
    )
    await userEvent.click(canvas.getByRole('button', { name: 'Previous page' }))
    await expect(await canvas.findByText(firstTitle)).toBeVisible()
  }
}

export const Filters: Story = {
  render: () => <GitHubTasks scenario="filters" />,
  async play({ canvas, canvasElement, userEvent }) {
    await expect(await canvas.findByText(firstTitle)).toBeVisible()
    const body = within(canvasElement.ownerDocument.body)
    await userEvent.click(canvas.getByRole('button', { name: 'Filters' }))
    await userEvent.click(body.getByRole('button', { name: 'Label' }))
    await userEvent.click(await body.findByRole('option', { name: 'documentation' }))
    await userEvent.keyboard('{Escape}')
    await expect(await canvas.findByText('No matching GitHub work')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Remove Label filter' }))
    await expect(await canvas.findByText(firstTitle)).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Assigned to me' }))
    await expect(await canvas.findByText('No matching GitHub work')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Clear search' }))
    await expect(await canvas.findByText(firstTitle)).toBeVisible()
    const search = canvas.getByPlaceholderText('Search GitHub issues...')
    await userEvent.clear(search)
    await userEvent.type(search, 'unmatched{Enter}')
    await expect(await canvas.findByText('No matching GitHub work')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Clear search' }))
    await expect(await canvas.findByText(firstTitle)).toBeVisible()
  }
}

export const PermissionDenied: Story = {
  render: () => <GitHubTasks scenario="retry" />,
  async play({ canvas, userEvent }) {
    await expect(await canvas.findByText(/The project account cannot read issues/)).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Retry' }))
    await expect(await canvas.findByText(firstTitle)).toBeVisible()
  }
}

export const CreateIssue: Story = {
  render: () => <GitHubTasks scenario="create" />,
  async play({ canvas, canvasElement, userEvent }) {
    await expect(await canvas.findByText(firstTitle)).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'New GitHub issue' }))
    const body = within(canvasElement.ownerDocument.body)
    const dialogElement = await waitFor(async () => {
      const element = body.getByRole('dialog', { name: 'New GitHub issue' })
      await expect(element).toBeVisible()
      return element
    })
    const dialog = within(dialogElement)
    const submit = dialog.getByRole('button', { name: 'Create issue' })
    await expect(submit).toBeDisabled()
    await userEvent.type(dialog.getByPlaceholderText('Short summary'), createdTitle)
    await userEvent.click(submit)
    await expect(await canvas.findByText(createdTitle)).toBeVisible()
    await waitFor(() => expect(dialogElement).not.toBeInTheDocument())
  }
}

export const IssueDetail: Story = {
  render: () => <GitHubTasks scenario="detail" />,
  async play({ canvas, userEvent }) {
    await userEvent.click(await canvas.findByText(firstTitle))
    await expect(
      await canvas.findByText('The selected filters should still be active after reopening Tasks.')
    ).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'GitHub list' }))
    await expect(await canvas.findByText(firstTitle)).toBeVisible()
  }
}
