import { useId } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import PullRequestPage from '@/components/PullRequestPage'
import type { ItemDialogTab } from '@/components/github/github-work-item-identity'
import type { PRCheckDetail } from '../../../src/shared/github/check-types'
import type { PRComment } from '../../../src/shared/github/comment-types'
import type {
  GitHubPRFile,
  GitHubPRFileContents
} from '../../../src/shared/github/pull-request-types'
import type { GitHubWorkItemDetails } from '../../../src/shared/github/work-item-types'
import {
  avatar,
  mountGitHubFixture,
  pullRequest,
  storyRepo,
  updatedAt,
  useGitHubFixture
} from './github-data'

const meta = { title: 'Tasks/Pull Request', parameters: { layout: 'fullscreen' } } satisfies Meta
export default meta

type Story = StoryObj<typeof meta>
type Mode =
  | 'ready'
  | 'empty'
  | 'busy'
  | 'pending-checks'
  | 'failing-checks'
  | 'missing-files'
  | 'missing-diff'
  | 'missing-repo'
  | 'missing-details'
const commentText = 'The saved view also restores after switching projects.'
const description = 'Restore the last selected view for each project independently.'
const file: GitHubPRFile = {
  path: 'docs/project-views.md',
  status: 'modified',
  additions: 2,
  deletions: 1,
  isBinary: false,
  viewerViewedState: 'UNVIEWED'
}
const contents: GitHubPRFileContents = {
  original: '# Project views\n\nOpen the default view.\n',
  modified:
    '# Project views\n\nResume the last selected view.\nEach project remembers its own selection.\n',
  originalIsBinary: false,
  modifiedIsBinary: false
}
const passing: PRCheckDetail[] = [
  { name: 'Typecheck', status: 'completed', conclusion: 'success', url: null },
  { name: 'Project view tests', status: 'completed', conclusion: 'success', url: null }
]
const failing: PRCheckDetail[] = [passing[0], { ...passing[1], conclusion: 'failure' }]
const pending: PRCheckDetail[] = [
  passing[0],
  { ...passing[1], status: 'in_progress', conclusion: null }
]

function Review({ tab, mode = 'ready' }: { tab: ItemDialogTab; mode?: Mode }) {
  const mountId = useId()
  const repo = storyRepo(`pr-${tab}-${mode}-${mountId}`)
  const item = pullRequest(repo.id)
  const { ready, lifetime } = useGitHubFixture(() => {
    const comment: PRComment = {
      id: 101,
      author: 'mika-review',
      authorAvatarUrl: avatar,
      body: commentText,
      createdAt: updatedAt,
      url: `${item.url}#issuecomment-101`
    }
    let filesUnavailable = mode === 'missing-files'
    let diffUnavailable = mode === 'missing-diff'
    let checks =
      mode === 'empty'
        ? []
        : mode === 'failing-checks'
          ? failing
          : mode === 'pending-checks'
            ? pending
            : passing
    let viewed = false
    const loading = new Promise<never>(() => undefined)
    return mountGitHubFixture(
      {
        'github.workItemDetails': ({
          userRefresh
        }): GitHubWorkItemDetails | null | Promise<never> => {
          if (mode === 'busy') {
            return loading
          }
          if (mode === 'missing-details') {
            return null
          }
          if (userRefresh) {
            filesUnavailable = false
            if (mode === 'failing-checks') {
              checks = passing
            }
          }
          return {
            item,
            body: description,
            comments: [
              comment,
              {
                ...comment,
                id: 103,
                url: `${item.url}#discussion_r103`,
                body: 'Please mention that changing the view only affects this project.',
                path: file.path,
                side: 'RIGHT',
                line: 4,
                threadId: 'atlas-thread-103'
              }
            ],
            headSha: item.headSha,
            baseSha: 'a'.repeat(40),
            pullRequestId: 'atlas-pr-87',
            checks,
            files:
              filesUnavailable || mode === 'empty'
                ? []
                : [{ ...file, viewerViewedState: viewed ? 'VIEWED' : 'UNVIEWED' }],
            filesUnavailable
          }
        },
        'github.prChecks': () => passing,
        'github.prFileContents': () => {
          if (diffUnavailable) {
            diffUnavailable = false
            throw new Error('GitHub could not load the file contents.')
          }
          return contents
        },
        'github.setPRFileViewed': (params) => {
          viewed = params.viewed === true
          return params.path === file.path
        },
        'github.listAssignableUsers': () => [],
        'github.addIssueComment': ({ body }) => ({
          ok: true,
          comment: {
            ...comment,
            id: 102,
            body: typeof body === 'string' ? body : '',
            url: `${item.url}#issuecomment-102`
          }
        })
      },
      { repos: [repo], featureInteractions: {} }
    )
  })
  return (
    <div className="h-screen min-h-0 bg-background">
      {ready && (
        <PullRequestPage
          workItem={item}
          repoPath={mode === 'missing-repo' ? null : repo.path}
          initialTab={tab}
          onUse={() => undefined}
          onClose={() => undefined}
        />
      )}
      {lifetime}
    </div>
  )
}

export const Conversation: Story = {
  render: () => <Review tab="conversation" />,
  async play({ canvas, userEvent }) {
    await expect(await canvas.findByText(commentText)).toBeVisible()
    await expect(canvas.getByText(description)).toBeVisible()
    await expect(
      canvas.getByText('Please mention that changing the view only affects this project.')
    ).toBeVisible()
    const input = canvas.getByPlaceholderText('Add a comment…')
    const send = canvas.getByRole('button', { name: 'Send comment' })
    await expect(send).toBeDisabled()
    await userEvent.type(input, 'Verified the restore behavior.')
    await userEvent.click(send)
    await expect(await canvas.findByText('Verified the restore behavior.')).toBeVisible()
    await expect(input).toHaveValue('')
    const conversation = canvas.getByRole('tab', { name: 'Conversation' })
    await userEvent.click(conversation)
    await userEvent.keyboard('{ArrowRight}')
    await expect(canvas.getByRole('tab', { name: /Checks/ })).toHaveAttribute(
      'aria-selected',
      'true'
    )
    await userEvent.keyboard('{ArrowLeft}')
    await expect(conversation).toHaveAttribute('aria-selected', 'true')
  }
}

export const Checks: Story = {
  render: () => <Review tab="checks" />,
  async play({ canvas }) {
    await expect(await canvas.findByText('All checks passing')).toBeVisible()
    await expect(canvas.getByText('Typecheck')).toBeVisible()
  }
}

export const ChecksFailing: Story = {
  render: () => <Review tab="checks" mode="failing-checks" />,
  async play({ canvas, userEvent }) {
    await expect(await canvas.findByText('1 check failing')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Refresh checks' }))
    await expect(await canvas.findByText('All checks passing')).toBeVisible()
  }
}

export const ChecksPending: Story = {
  render: () => <Review tab="checks" mode="pending-checks" />,
  async play({ canvas }) {
    await expect(await canvas.findByText('1 check pending')).toBeVisible()
  }
}

export const ChecksEmpty: Story = {
  render: () => <Review tab="checks" mode="empty" />,
  async play({ canvas }) {
    await expect(
      await canvas.findByText('This pull request has no reported checks yet.')
    ).toBeVisible()
  }
}

export const ChecksLoading: Story = {
  render: () => <Review tab="checks" mode="busy" />,
  async play({ canvas }) {
    await expect(await canvas.findByRole('status', { name: 'Loading checks' })).toBeVisible()
  }
}

export const Files: Story = {
  render: () => <Review tab="files" />,
  async play({ canvas, userEvent }) {
    await expect(await canvas.findByText('0 / 1 files viewed')).toBeVisible()
    await userEvent.click(
      await canvas.findByRole('checkbox', { name: 'Mark docs/project-views.md as viewed' })
    )
    await expect(await canvas.findByText('1 / 1 files viewed')).toBeVisible()
    const unmark = { name: 'Unmark docs/project-views.md as viewed' }
    await waitFor(() => expect(canvas.getByRole('checkbox', unmark)).toBeEnabled())
    await userEvent.click(canvas.getByRole('checkbox', unmark))
    await expect(await canvas.findByText('0 / 1 files viewed')).toBeVisible()
    const collapse = { name: 'Collapse file tree' }
    await userEvent.click(within(canvas.getByRole('complementary')).getByRole('button', collapse))
    await expect(canvas.getByRole('button', { name: 'Show file tree' })).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Show file tree' }))
    await expect(
      within(canvas.getByRole('complementary')).getByRole('button', collapse)
    ).toBeVisible()
  }
}

export const FilesUnavailable: Story = {
  render: () => <Review tab="files" mode="missing-files" />,
  async play({ canvas, userEvent }) {
    await expect(await canvas.findByText("Couldn't load changed files.")).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Retry' }))
    await expect(await canvas.findByText('0 / 1 files viewed')).toBeVisible()
  }
}

export const FileDiffUnavailable: Story = {
  render: () => <Review tab="files" mode="missing-diff" />,
  async play({ canvas, userEvent }) {
    const message = 'GitHub could not load the file contents.'
    await expect(await canvas.findByText(message)).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Retry' }))
    await waitFor(() => {
      expect(canvas.queryByText(message)).not.toBeInTheDocument()
      expect(canvas.queryByText('Loading diff...')).not.toBeInTheDocument()
    })
    await expect(
      canvas.getByRole('checkbox', { name: 'Mark docs/project-views.md as viewed' })
    ).toBeVisible()
  }
}

export const FilesEmpty: Story = {
  render: () => <Review tab="files" mode="empty" />,
  async play({ canvas }) {
    await expect(await canvas.findByText('No files changed.')).toBeVisible()
  }
}

export const FilesLoading: Story = {
  render: () => <Review tab="files" mode="busy" />,
  async play({ canvas }) {
    await expect(await canvas.findByRole('status', { name: 'Loading changed files' })).toBeVisible()
  }
}

export const RepositoryUnavailable: Story = {
  render: () => <Review tab="files" mode="missing-repo" />,
  async play({ canvas }) {
    await expect(
      await canvas.findByText('Repository access is unavailable for this pull request.')
    ).toBeVisible()
  }
}

export const DetailsUnavailable: Story = {
  render: () => <Review tab="conversation" mode="missing-details" />,
  async play({ canvas }) {
    await expect(
      await canvas.findByText('Unable to load details for this GitHub item.')
    ).toBeVisible()
  }
}
