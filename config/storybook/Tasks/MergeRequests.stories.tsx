import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import GitLabItemDialog from '@/components/GitLabItemDialog'
import { Button } from '@/components/ui/button'
import { storyEnvironment, type StoryEnvironment } from '../environment'
import {
  closedGitLabMR,
  gitLabMR,
  gitLabRepo,
  jobLog,
  mergedGitLabMR,
  type GitLabScenario,
  useGitLabStorySession
} from './gitlab-data'
import { mrDescription, reviewFile } from './gitlab-review-data'

type Args = { scenario: GitLabScenario; state: 'opened' | 'closed' | 'merged' }

function MergeRequestSheet({
  scenario,
  state,
  environment
}: Args & { environment: StoryEnvironment }) {
  const [open, setOpen] = useState(true)
  const ready = useGitLabStorySession(scenario, environment)
  const item = state === 'closed' ? closedGitLabMR : state === 'merged' ? mergedGitLabMR : gitLabMR
  return ready ? (
    <div className="min-h-dvh bg-background p-6 text-foreground">
      <Button variant="outline" onClick={() => setOpen(true)}>
        {item.title}
      </Button>
      <GitLabItemDialog
        item={open ? item : null}
        repoId={gitLabRepo.id}
        repoPath={gitLabRepo.path}
        onClose={() => setOpen(false)}
      />
    </div>
  ) : null
}

const meta = {
  title: 'Tasks/Merge Requests',
  args: { scenario: 'normal', state: 'opened' },
  argTypes: { scenario: { control: false }, state: { control: false } },
  render: (args, { globals, id }) => {
    const environment = storyEnvironment(globals)
    return (
      <MergeRequestSheet
        key={`${id}:${args.scenario}:${args.state}:${JSON.stringify(environment)}`}
        {...args}
        environment={environment}
      />
    )
  }
} satisfies Meta<Args>

export default meta
type Story = StoryObj<typeof meta>

async function findSheet(canvasElement: HTMLElement) {
  return within(await within(canvasElement.ownerDocument.body).findByRole('dialog'))
}

export const Description: Story = {
  play: async ({ canvasElement }) => {
    const sheet = await findSheet(canvasElement)
    await expect(await sheet.findByText(mrDescription)).toBeVisible()
    await expect(sheet.getByText('1 approval remaining of 1 required')).toBeVisible()
    await expect(sheet.getByRole('button', { name: 'Merge' })).toBeVisible()
  }
}

export const Closed: Story = {
  args: { state: 'closed' },
  play: async ({ canvasElement }) => {
    const sheet = await findSheet(canvasElement)
    await expect(sheet.getByText(closedGitLabMR.title, { selector: 'header h2' })).toBeVisible()
    await expect(sheet.getByRole('button', { name: 'Reopen' })).toBeVisible()
  }
}

export const Merged: Story = {
  args: { state: 'merged' },
  play: async ({ canvasElement }) => {
    const sheet = await findSheet(canvasElement)
    await expect(sheet.getByText(mergedGitLabMR.title, { selector: 'header h2' })).toBeVisible()
    await expect(sheet.queryByRole('button', { name: /^(Merge|Reopen)$/ })).not.toBeInTheDocument()
  }
}

export const DetailsLoading: Story = {
  args: { scenario: 'detail-loading' },
  play: async ({ canvasElement }) => {
    const sheet = await findSheet(canvasElement)
    await waitFor(() => expect(sheet.getByRole('button', { name: 'Refresh' })).toBeDisabled())
    await expect(sheet.getByText(gitLabMR.title, { selector: 'header h2' })).toBeVisible()
  }
}

export const DetailsUnavailable: Story = {
  args: { scenario: 'detail-failure' },
  play: async ({ canvasElement }) => {
    const sheet = await findSheet(canvasElement)
    await expect(
      await sheet.findByText('Could not load this item. Refresh to try again.')
    ).toBeVisible()
  }
}

export const RetryDetails: Story = {
  args: { scenario: 'detail-failure' },
  play: async ({ canvasElement, userEvent }) => {
    const sheet = await findSheet(canvasElement)
    await expect(
      await sheet.findByText('Could not load this item. Refresh to try again.')
    ).toBeVisible()
    await userEvent.click(sheet.getByRole('button', { name: 'Refresh' }))
    await expect(await sheet.findByText(mrDescription)).toBeVisible()
  }
}

export const Conversation: Story = {
  play: async ({ canvasElement, userEvent }) => {
    const sheet = await findSheet(canvasElement)
    await userEvent.click(sheet.getByRole('tab', { name: /Conversation/ }))
    await expect(
      await sheet.findByText('Can we keep the retry window below five seconds?')
    ).toBeVisible()
    await userEvent.click(sheet.getByRole('button', { name: 'Resolve' }))
    await expect(await sheet.findByText('resolved', { exact: true })).toBeVisible()
    await userEvent.click(sheet.getByRole('button', { name: 'Reopen' }))
    await expect(await sheet.findByRole('button', { name: 'Resolve' })).toBeVisible()
  }
}

export const EmptyConversation: Story = {
  args: { scenario: 'no-comments' },
  play: async ({ canvasElement, userEvent }) => {
    const sheet = await findSheet(canvasElement)
    await userEvent.click(sheet.getByRole('tab', { name: /Conversation/ }))
    await expect(await sheet.findByText('No comments yet.')).toBeVisible()
  }
}

export const Comment: Story = {
  args: { scenario: 'no-comments' },
  play: async ({ canvasElement, userEvent }) => {
    const sheet = await findSheet(canvasElement)
    await expect(await sheet.findByText(mrDescription)).toBeVisible()
    await userEvent.click(sheet.getByRole('tab', { name: /Conversation/ }))
    const draft = sheet.getByPlaceholderText('Comment on !18…')
    const submit = sheet.getByRole('button', { name: 'Comment' })
    await expect(submit).toBeDisabled()
    await userEvent.type(draft, 'Added coverage for the retry cap.')
    await userEvent.click(submit)
    await expect(await sheet.findByText('Added coverage for the retry cap.')).toBeVisible()
    await expect(draft).toHaveValue('')
  }
}

export const CommentDraftReset: Story = {
  play: async ({ canvas, canvasElement, userEvent }) => {
    const sheet = await findSheet(canvasElement)
    await userEvent.type(sheet.getByPlaceholderText('Comment on !18…'), 'Unsaved review note')
    await userEvent.keyboard('{Escape}')
    await userEvent.click(await canvas.findByRole('button', { name: gitLabMR.title }))
    await expect(
      (await findSheet(canvasElement)).getByPlaceholderText('Comment on !18…')
    ).toHaveValue('')
  }
}

export const Edit: Story = {
  play: async ({ canvasElement, userEvent }) => {
    const sheet = await findSheet(canvasElement)
    await userEvent.click(await sheet.findByRole('button', { name: 'Edit' }))
    const edit = sheet.getByRole('tabpanel', { name: 'Description' })
    await expect(within(edit).getByDisplayValue(gitLabMR.title)).toBeVisible()
    await expect(await within(edit).findByRole('button', { name: 'reliability' })).toBeVisible()
  }
}

export const SaveDetails: Story = {
  play: async ({ canvasElement, userEvent }) => {
    const sheet = await findSheet(canvasElement)
    await userEvent.click(await sheet.findByRole('button', { name: 'Edit' }))
    const title = sheet.getByDisplayValue(gitLabMR.title)
    await userEvent.clear(title)
    await userEvent.type(title, 'Enforce the dispatch retry cap')
    await userEvent.click(await sheet.findByRole('button', { name: 'reliability' }))
    await userEvent.click(sheet.getByRole('button', { name: 'Save' }))
    await expect(
      await sheet.findByText('Enforce the dispatch retry cap', { selector: 'header h2' })
    ).toBeVisible()
    await expect(sheet.getByText('reliability', { exact: true })).toBeVisible()
  }
}

export const CancelEdit: Story = {
  play: async ({ canvasElement, userEvent }) => {
    const sheet = await findSheet(canvasElement)
    await userEvent.click(await sheet.findByRole('button', { name: 'Edit' }))
    const title = sheet.getByDisplayValue(gitLabMR.title)
    await userEvent.clear(title)
    await userEvent.type(title, 'Unsaved title')
    await userEvent.click(sheet.getByRole('button', { name: 'Cancel' }))
    await expect(await sheet.findByText(mrDescription)).toBeVisible()
    await userEvent.click(sheet.getByRole('button', { name: 'Edit' }))
    await expect(sheet.getByDisplayValue(gitLabMR.title)).toBeVisible()
  }
}

export const Reviewers: Story = {
  play: async ({ canvasElement, userEvent }) => {
    const sheet = await findSheet(canvasElement)
    await userEvent.click(await sheet.findByRole('button', { name: 'Manage' }))
    const picker = await sheet.findByRole('combobox')
    await userEvent.selectOptions(
      picker,
      await within(picker).findByRole('option', { name: 'sam' })
    )
    await userEvent.click(sheet.getByRole('button', { name: 'Add' }))
    await expect(await sheet.findByRole('button', { name: 'Remove reviewer sam' })).toBeVisible()
    await expect(sheet.getByText('Dispatch maintainers')).toBeVisible()
  }
}

export const Files: Story = {
  play: async ({ canvasElement, userEvent }) => {
    const sheet = await findSheet(canvasElement)
    await userEvent.click(sheet.getByRole('tab', { name: /Files/ }))
    const file = await sheet.findByRole('group', { name: reviewFile })
    await expect(within(file).getByText('+ return Math.min(attempt * 1000, 5000)')).toBeVisible()
  }
}

export const EmptyFiles: Story = {
  args: { scenario: 'no-files' },
  play: async ({ canvasElement, userEvent }) => {
    const sheet = await findSheet(canvasElement)
    await userEvent.click(sheet.getByRole('tab', { name: /Files/ }))
    await expect(await sheet.findByText('No changed files.')).toBeVisible()
  }
}

export const InlineReview: Story = {
  play: async ({ canvasElement, userEvent }) => {
    const sheet = await findSheet(canvasElement)
    await userEvent.click(sheet.getByRole('tab', { name: /Files/ }))
    const files = within(sheet.getByRole('tabpanel', { name: /Files/ }))
    await userEvent.selectOptions(await files.findByRole('combobox'), reviewFile)
    await userEvent.type(files.getByPlaceholderText('Line'), '12')
    await userEvent.type(
      files.getByPlaceholderText('Inline comment'),
      'The cap matches the dispatch interval.'
    )
    await userEvent.click(files.getByRole('button', { name: 'Comment' }))
    await waitFor(() => expect(files.getByPlaceholderText('Inline comment')).toHaveValue(''))
    await userEvent.click(sheet.getByRole('tab', { name: /Conversation/ }))
    await expect(await sheet.findByText('The cap matches the dispatch interval.')).toBeVisible()
  }
}

export const Pipeline: Story = {
  play: async ({ canvasElement, userEvent }) => {
    const sheet = await findSheet(canvasElement)
    await userEvent.click(sheet.getByRole('tab', { name: /Pipeline/ }))
    await expect(await sheet.findByRole('button', { name: 'unit-tests' })).toBeVisible()
    await expect(sheet.getByText('1m 18s')).toBeVisible()
    await expect(sheet.getByRole('button', { name: 'bundle' })).toBeVisible()
  }
}

export const EmptyPipeline: Story = {
  args: { scenario: 'no-pipeline' },
  play: async ({ canvasElement, userEvent }) => {
    const sheet = await findSheet(canvasElement)
    await userEvent.click(sheet.getByRole('tab', { name: /Pipeline/ }))
    await expect(await sheet.findByText('No pipeline runs for this MR.')).toBeVisible()
  }
}

export const JobLog: Story = {
  play: async ({ canvasElement, userEvent }) => {
    const sheet = await findSheet(canvasElement)
    await userEvent.click(sheet.getByRole('tab', { name: /Pipeline/ }))
    const job = await sheet.findByRole('button', { name: 'unit-tests' })
    await userEvent.click(job)
    await expect(await sheet.findByText(jobLog)).toBeVisible()
    await userEvent.click(sheet.getByRole('button', { name: 'Hide' }))
    await expect(sheet.queryByText(jobLog)).not.toBeInTheDocument()
    await userEvent.click(job)
    await expect(await sheet.findByText(jobLog)).toBeVisible()
  }
}

export const JobLogLoading: Story = {
  args: { scenario: 'log-loading' },
  play: async ({ canvasElement, userEvent }) => {
    const sheet = await findSheet(canvasElement)
    await userEvent.click(sheet.getByRole('tab', { name: /Pipeline/ }))
    await userEvent.click(await sheet.findByRole('button', { name: 'unit-tests' }))
    await expect(await sheet.findByText('Loading log')).toBeVisible()
  }
}

export const JobLogPermissionDenied: Story = {
  args: { scenario: 'log-failure' },
  play: async ({ canvasElement, userEvent }) => {
    const sheet = await findSheet(canvasElement)
    await userEvent.click(sheet.getByRole('tab', { name: /Pipeline/ }))
    await userEvent.click(await sheet.findByRole('button', { name: 'unit-tests' }))
    await expect(
      await sheet.findByText('You do not have permission to view this job log.')
    ).toBeVisible()
  }
}

export const RetryJob: Story = {
  play: async ({ canvasElement, userEvent }) => {
    const sheet = await findSheet(canvasElement)
    await userEvent.click(sheet.getByRole('tab', { name: /Pipeline/ }))
    await userEvent.click(await sheet.findByRole('button', { name: 'Retry' }))
    await expect(await sheet.findByText('pending', { exact: true })).toBeVisible()
    await expect(sheet.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
  }
}
