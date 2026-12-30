import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import TaskPage from '@/components/task-page/TaskPage'
import { RailPageModeProvider } from '@/components/rail-page/rail-page-mode'
import { storyEnvironment, type StoryEnvironment } from '../environment'
import {
  gitLabIssue,
  gitLabMR,
  issueDescription,
  listFailure,
  mergedGitLabMR,
  secondGitLabIssue,
  type GitLabScenario,
  useGitLabStorySession
} from './gitlab-data'

type Args = { scenario: GitLabScenario }

function GitLabTasks({ scenario, environment }: Args & { environment: StoryEnvironment }) {
  const ready = useGitLabStorySession(scenario, environment, true)
  return ready ? (
    <div className="flex h-dvh min-h-0 bg-background text-foreground">
      <RailPageModeProvider value>
        <TaskPage />
      </RailPageModeProvider>
    </div>
  ) : null
}

const meta = {
  title: 'Tasks/GitLab',
  args: { scenario: 'normal' },
  argTypes: { scenario: { control: false } },
  render: ({ scenario }, { globals, id }) => {
    const environment = storyEnvironment(globals)
    return (
      <GitLabTasks
        key={`${id}:${scenario}:${JSON.stringify(environment)}`}
        scenario={scenario}
        environment={environment}
      />
    )
  }
} satisfies Meta<Args>

export default meta
type Story = StoryObj<typeof meta>

export const MergeRequests: Story = {
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(gitLabMR.title)).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Open' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
  }
}

export const MergeRequestFilters: Story = {
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByText(gitLabMR.title)).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Reviewing' }))
    await expect(await canvas.findByText(gitLabMR.title)).toBeVisible()
    await expect(canvas.queryByText('Stream dispatch metrics')).not.toBeInTheDocument()
    await userEvent.click(canvas.getByRole('button', { name: 'Everyone' }))
    await userEvent.click(canvas.getByRole('button', { name: 'Merged' }))
    await expect(await canvas.findByText(mergedGitLabMR.title)).toBeVisible()
    await expect(canvas.queryByText(gitLabMR.title)).not.toBeInTheDocument()
  }
}

export const Issues: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Issues' }))
    await expect(await canvas.findByText(secondGitLabIssue.title)).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Assigned to me' }))
    await expect(await canvas.findByText(gitLabIssue.title)).toBeVisible()
    await expect(canvas.queryByText(secondGitLabIssue.title)).not.toBeInTheDocument()
    await userEvent.click(canvas.getByRole('button', { name: 'Open' }))
    await expect(await canvas.findByText(secondGitLabIssue.title)).toBeVisible()
  }
}

export const MyTodos: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'My Todos' }))
    await expect(await canvas.findByText('review requested')).toBeVisible()
    await expect(canvas.getByText(gitLabMR.title)).toBeVisible()
    await expect(canvas.getByText(gitLabIssue.title)).toBeVisible()
  }
}

export const EmptyMergeRequests: Story = {
  args: { scenario: 'empty' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('No GitLab merge requests')).toBeVisible()
  }
}

export const EmptyIssues: Story = {
  args: { scenario: 'empty' },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Issues' }))
    await expect(await canvas.findByText('No GitLab issues')).toBeVisible()
  }
}

export const EmptyTodos: Story = {
  args: { scenario: 'empty' },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'My Todos' }))
    await expect(await canvas.findByText('No pending todos. You’re all caught up!')).toBeVisible()
  }
}

export const NoProjectForTodos: Story = {
  args: { scenario: 'no-project' },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'My Todos' }))
    await expect(
      await canvas.findByText('Select a project so we can authenticate to GitLab.')
    ).toBeVisible()
  }
}

export const Loading: Story = {
  args: { scenario: 'loading' },
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByRole('button', { name: 'Refresh GitLab work items' })
    ).toBeDisabled()
    await expect(canvas.queryByText('No GitLab merge requests')).not.toBeInTheDocument()
  }
}

export const ListUnavailable: Story = {
  args: { scenario: 'failure' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('alert')).toHaveTextContent(listFailure)
  }
}

export const RetryList: Story = {
  args: { scenario: 'failure' },
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByRole('alert')).toHaveTextContent(listFailure)
    await userEvent.click(canvas.getByRole('button', { name: 'Retry' }))
    await expect(await canvas.findByText(gitLabMR.title)).toBeVisible()
    await expect(canvas.queryByRole('alert')).not.toBeInTheDocument()
  }
}

export const TodosUnavailable: Story = {
  args: { scenario: 'failure' },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'My Todos' }))
    await expect(await canvas.findByRole('alert')).toHaveTextContent('Could not load GitLab todos.')
  }
}

export const RetryTodos: Story = {
  args: { scenario: 'failure' },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'My Todos' }))
    await expect(await canvas.findByRole('alert')).toHaveTextContent('Could not load GitLab todos.')
    await userEvent.click(canvas.getByRole('button', { name: 'Retry' }))
    await expect(await canvas.findByText('review requested')).toBeVisible()
  }
}

export const IssuesUnavailable: Story = {
  args: { scenario: 'failure' },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Issues' }))
    await expect(await canvas.findByRole('alert')).toHaveTextContent(listFailure)
    await expect(canvas.queryByText('No GitLab issues')).not.toBeInTheDocument()
  }
}

export const IssueDetails: Story = {
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Issues' }))
    const title = await canvas.findByText(gitLabIssue.title)
    const row = title.closest<HTMLElement>('[role="button"]')
    if (!row) {
      throw new Error('GitLab issue row is not keyboard accessible')
    }
    row.focus()
    await userEvent.keyboard('{Enter}')
    const page = within(canvasElement.ownerDocument.body)
    await waitFor(async () => {
      const sheet = within(page.getByRole('dialog', { name: gitLabIssue.title }))
      await expect(sheet.getByText(issueDescription)).toBeVisible()
    })
  }
}
