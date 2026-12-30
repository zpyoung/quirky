import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { Toaster } from 'sonner'
import { expect, fn, screen, userEvent, waitFor, within } from 'storybook/test'
import JiraIssueWorkspace from '@/components/JiraIssueWorkspace'
import { TaskPageJiraIssueDialog } from '@/components/task-page/jira/IssueDialog'
import { TaskPageJiraIssueList } from '@/components/task-page-jira-issue-list'
import { getJiraStatusTone } from '@/components/task-page-jira-status-tone'
import { jiraListGridStyle } from '@/components/jira-list-columns'
import type { JiraIssue } from '../../../src/shared/jira-types'
import type { Worktree } from '../../../src/shared/worktree/types'
import {
  createJiraSession,
  jiraColumns,
  jiraCommentFailure,
  jiraCommentText,
  jiraIssueDescription,
  jiraIssueTitle,
  jiraSource,
  jiraStatusOrder,
  makeJiraIssue,
  useJiraCreationFixture,
  useJiraStoryBridge
} from './jira-data'

type CreateState = 'new' | 'required' | 'loading' | 'failure' | 'submitting'
type DetailState = 'detail' | 'edit' | 'links' | 'workspace' | 'empty' | 'retry'
type Args = {
  state: CreateState | DetailState
  onLink?: (value: string) => void
  onOpenWorkspace?: (workspace: Worktree) => void
}

const workspace: Worktree = {
  id: 'jira-story::/preview/keyboard-focus',
  repoId: 'jira-story',
  path: '/preview/keyboard-focus',
  head: 'cbd154a',
  branch: 'refs/heads/atlas-41-keyboard-focus',
  isBare: false,
  isMainWorktree: false,
  displayName: 'Keyboard focus fix',
  comment: '',
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  linkedWorkItem: {
    provider: 'jira',
    type: 'issue',
    number: 41,
    title: jiraIssueTitle,
    jiraIdentifier: 'ATLAS-41',
    url: 'https://atlas.example.invalid/browse/ATLAS-41'
  },
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0
}

function JiraCreatePreview({ state }: { state: CreateState }) {
  const [created, setCreated] = useState<JiraIssue[]>([])
  const [session] = useState(() => createJiraSession([]))
  const ready = useJiraStoryBridge(session)
  const creation = useJiraCreationFixture({ state, onCreate: (issue) => setCreated([issue]) })
  return ready ? (
    <div className="@container p-4" style={jiraListGridStyle(jiraColumns)}>
      <TaskPageJiraIssueDialog
        model={{
          ...creation,
          jiraIssueCreationSource: jiraSource,
          newJiraIssueSummaryAvailable: false
        }}
      />
      <TaskPageJiraIssueList
        issues={created}
        statusOrder={jiraStatusOrder}
        selectedIssue={null}
        formatUpdatedAt={() => 'Dec 20'}
        getStatusTone={getJiraStatusTone}
        showSiteContext
        onOpenIssue={() => {}}
        onStartWorkspace={() => {}}
        columns={jiraColumns}
      />
    </div>
  ) : null
}

function JiraDetailPreview({
  state,
  onLink,
  onOpenWorkspace
}: Omit<Args, 'state'> & { state: DetailState }) {
  const [issue] = useState(() => makeJiraIssue())
  const [session] = useState(() =>
    createJiraSession([issue], {
      comments: state === 'empty' || state === 'retry' ? state : undefined
    })
  )
  const [selected, setSelected] = useState<JiraIssue | null>(state === 'workspace' ? null : issue)
  const ready = useJiraStoryBridge(session, onLink)
  return ready ? (
    <div className="@container p-4" style={jiraListGridStyle(jiraColumns)}>
      <Toaster />
      <TaskPageJiraIssueList
        issues={session.issues()}
        statusOrder={jiraStatusOrder}
        selectedIssue={selected}
        formatUpdatedAt={() => 'Dec 20'}
        getStatusTone={getJiraStatusTone}
        showSiteContext
        onOpenIssue={setSelected}
        onStartWorkspace={setSelected}
        getIssueWorkspaces={state === 'workspace' ? () => [workspace] : undefined}
        onOpenWorkspace={onOpenWorkspace}
        columns={jiraColumns}
      />
      <JiraIssueWorkspace
        issue={selected}
        onUse={() => {}}
        onClose={() => setSelected(null)}
        sourceContext={jiraSource}
      />
    </div>
  ) : null
}

const meta: Meta<Args> = {
  title: 'Tasks/Jira Issue',
  parameters: { layout: 'fullscreen' },
  render: ({ state, ...actions }, context) => {
    if (
      state === 'new' ||
      state === 'required' ||
      state === 'loading' ||
      state === 'failure' ||
      state === 'submitting'
    ) {
      return <JiraCreatePreview key={context.id} state={state} />
    }
    return <JiraDetailPreview key={context.id} state={state} {...actions} />
  }
}
export default meta
type Story = StoryObj<Args>

export const Detail: Story = {
  args: { state: 'detail' },
  play: async () => {
    const dialog = await screen.findByRole('dialog', { name: jiraIssueTitle })
    await waitFor(() => expect(within(dialog).getByText(jiraIssueDescription)).toBeVisible())
    await waitFor(() => expect(within(dialog).getByText(jiraCommentText)).toBeVisible())
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close Jira issue preview' }))
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    const row = await screen.findByRole('button', { name: new RegExp(jiraIssueTitle) })
    row.focus()
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(screen.getByRole('dialog', { name: jiraIssueTitle })).toBeVisible())
  }
}
export const EditTitle: Story = {
  args: { state: 'edit' },
  play: async () => {
    const updated = 'Keep keyboard focus when the issue list refreshes'
    const dialog = await screen.findByRole('dialog', { name: jiraIssueTitle })
    await within(dialog).findByText(jiraCommentText)
    const title = await within(dialog).findByDisplayValue(jiraIssueTitle)
    await userEvent.clear(title)
    await userEvent.type(title, `${updated}{Enter}`)
    await waitFor(() => expect(screen.getByRole('dialog', { name: updated })).toBeVisible())
  }
}
export const ChangeStatus: Story = {
  args: { state: 'edit' },
  play: async () => {
    const dialog = await screen.findByRole('dialog', { name: jiraIssueTitle })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Change status: To Do' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Start progress' }))
    await waitFor(() =>
      expect(
        within(dialog).getByRole('button', { name: 'Change status: In Progress' })
      ).toBeVisible()
    )
  }
}
export const IssueLinks: Story = {
  args: { state: 'links', onLink: fn() },
  play: async ({ args }) => {
    const dialog = await screen.findByRole('dialog', { name: jiraIssueTitle })
    const url = makeJiraIssue().url
    await userEvent.click(within(dialog).getByRole('button', { name: 'Open in Jira' }))
    await expect(args.onLink).toHaveBeenCalledWith(url)
    await userEvent.click(within(dialog).getByRole('button', { name: 'Copy URL' }))
    await waitFor(() => expect(screen.getByText('URL copied')).toBeVisible())
  }
}
export const LinkedWorkspace: Story = {
  args: { state: 'workspace', onOpenWorkspace: fn() },
  play: async ({ args }) => {
    await userEvent.click(
      await screen.findByRole('button', { name: '1 workspace linked to ATLAS-41' })
    )
    await waitFor(() =>
      expect(screen.getByRole('menuitem', { name: 'Keyboard focus fix' })).toBeVisible()
    )
    await userEvent.click(screen.getByRole('menuitem', { name: 'Keyboard focus fix' }))
    await expect(args.onOpenWorkspace).toHaveBeenCalledWith(workspace)
    await waitFor(() =>
      expect(screen.queryByRole('menu', { hidden: true })).not.toBeInTheDocument()
    )
  }
}
export const NoComments: Story = {
  args: { state: 'empty' },
  play: async () => {
    await waitFor(() => expect(screen.getByText('No comments yet.')).toBeVisible())
    await waitFor(() => expect(screen.getByPlaceholderText('Add a Jira comment...')).toBeVisible())
  }
}
export const AddComment: Story = {
  args: { state: 'empty' },
  play: async () => {
    await screen.findByText('No comments yet.')
    const comment = 'Confirmed on the latest desktop build.'
    await userEvent.type(screen.getByPlaceholderText('Add a Jira comment...'), comment)
    await userEvent.click(screen.getByRole('button', { name: 'Comment' }))
    await waitFor(() => expect(screen.getByText(comment)).toBeVisible())
    await expect(screen.getByPlaceholderText('Add a Jira comment...')).toHaveValue('')
  }
}
export const CommentsUnavailable: Story = {
  args: { state: 'retry' },
  play: async () => {
    await waitFor(() => expect(screen.getByText(jiraCommentFailure)).toBeVisible())
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(screen.getByText(jiraCommentText)).toBeVisible())
    await expect(screen.queryByText(jiraCommentFailure)).not.toBeInTheDocument()
  }
}
export const Create: Story = {
  args: { state: 'new' },
  play: async () => {
    const dialog = await screen.findByRole('dialog', { name: 'New Jira issue' })
    await waitFor(() =>
      expect(within(dialog).getByText('Creates a new issue in ATLAS.')).toBeVisible()
    )
    await expect(within(dialog).getByRole('button', { name: 'Create issue' })).toBeDisabled()
  }
}
export const CreateWithRequiredFields: Story = {
  args: { state: 'required' },
  play: async () => {
    const dialog = await screen.findByRole('dialog', { name: 'New Jira issue' })
    const submit = within(dialog).getByRole('button', { name: 'Create issue' })
    await expect(submit).toBeDisabled()
    await userEvent.type(
      within(dialog).getByPlaceholderText('Enter Impact'),
      'Desktop accessibility'
    )
    await expect(submit).toBeEnabled()
  }
}
export const SubmitNewIssue: Story = {
  args: { state: 'new' },
  play: async () => {
    const dialog = await screen.findByRole('dialog', { name: 'New Jira issue' })
    const title = 'Report unreadable sprint labels'
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Title' }), `${title}{Enter}`)
    await expect(await screen.findByRole('heading', { name: title })).toBeVisible()
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { hidden: true })).not.toBeInTheDocument()
    )
  }
}
export const LoadingCreateFields: Story = {
  args: { state: 'loading' },
  play: async () => {
    await waitFor(() => expect(screen.getByText('Loading required Jira fields…')).toBeVisible())
    await expect(screen.getByRole('button', { name: 'Create issue' })).toBeDisabled()
  }
}
export const CreateFieldsUnavailable: Story = {
  args: { state: 'failure' },
  play: async () => {
    await waitFor(() =>
      expect(screen.getByText('Jira denied access to the create fields for ATLAS.')).toBeVisible()
    )
  }
}
export const Creating: Story = {
  args: { state: 'submitting' },
  play: async () => {
    await expect(await screen.findByRole('button', { name: 'Creating…' })).toBeDisabled()
    await expect(screen.getByRole('textbox', { name: 'Title' })).toBeDisabled()
  }
}
