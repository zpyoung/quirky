import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, screen, userEvent, waitFor } from 'storybook/test'
import { JiraConnectDialog } from '@/components/jira-connect-dialog'
import { storyEnvironment } from '../environment'
import { JiraBrowse, savedFilter, type BrowseState } from './JiraBrowse'
import {
  createJiraSession,
  jiraConnectFailure,
  jiraIssueTitle,
  jiraLocalTarget,
  useJiraStoryBridge
} from './jira-data'

type ConnectState = 'cloud' | 'server' | 'basic' | 'busy' | 'rejected'
type Args = { state: BrowseState | ConnectState }

function JiraConnectPreview({ state }: { state: ConnectState }) {
  const [open, setOpen] = useState(true)
  const [session] = useState(() =>
    createJiraSession([], { connect: state === 'busy' || state === 'rejected' ? state : 'ready' })
  )
  const ready = useJiraStoryBridge(session)
  return ready ? (
    <JiraConnectDialog open={open} onOpenChange={setOpen} target={jiraLocalTarget} />
  ) : null
}

const meta: Meta<Args> = {
  title: 'Tasks/Jira',
  parameters: { layout: 'fullscreen' },
  render: ({ state }, context) => {
    if (
      state === 'cloud' ||
      state === 'server' ||
      state === 'basic' ||
      state === 'busy' ||
      state === 'rejected'
    ) {
      return <JiraConnectPreview key={context.id} state={state} />
    }
    const environment = storyEnvironment(context.globals)
    return (
      <JiraBrowse
        key={`${context.id}:${JSON.stringify(environment)}`}
        state={state}
        environment={environment}
      />
    )
  }
}
export default meta
type Story = StoryObj<Args>

const jiraDialog = () => screen.findByRole('dialog', { name: 'Connect Jira site' })
const searchBox = () =>
  screen.findByPlaceholderText('Search issues or enter JQL, e.g. project = ABC')

async function enterCredentials() {
  const dialog = await jiraDialog()
  await userEvent.type(
    screen.getByLabelText('Jira Cloud site URL'),
    'https://atlas.example.invalid'
  )
  await userEvent.type(screen.getByLabelText('API token'), 'preview-token')
  await userEvent.click(screen.getByRole('button', { name: 'Connect' }))
  return dialog
}

export const ConnectCloud: Story = {
  args: { state: 'cloud' },
  play: async () => {
    await jiraDialog()
    await waitFor(() =>
      expect(screen.getByLabelText('Atlassian email (optional for scoped tokens)')).toBeVisible()
    )
    await expect(screen.getByRole('button', { name: 'Connect' })).toBeDisabled()
  }
}
export const ConnectServerToken: Story = {
  args: { state: 'server' },
  play: async () => {
    await jiraDialog()
    await userEvent.type(screen.getByLabelText('API token'), 'preview-token')
    await userEvent.click(screen.getByRole('radio', { name: 'Self-hosted' }))
    await expect(screen.getByLabelText('Personal access token')).toHaveValue('')
  }
}
export const ConnectServerPassword: Story = {
  args: { state: 'basic' },
  play: async () => {
    await jiraDialog()
    await userEvent.click(screen.getByRole('radio', { name: 'Self-hosted' }))
    await userEvent.click(screen.getByRole('radio', { name: 'Username & password' }))
    await waitFor(async () => {
      await expect(screen.getByLabelText('Username')).toBeVisible()
      await expect(screen.getByLabelText('Password')).toBeVisible()
    })
  }
}
export const Connecting: Story = {
  args: { state: 'busy' },
  play: async () => {
    await enterCredentials()
    await expect(await screen.findByRole('button', { name: 'Verifying…' })).toBeDisabled()
    await expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()
  }
}
export const ConnectionRejected: Story = {
  args: { state: 'rejected' },
  play: async () => {
    await enterCredentials()
    await expect(await screen.findByRole('alert')).toHaveTextContent(jiraConnectFailure)
    await expect(screen.getByRole('button', { name: 'Connect' })).toBeEnabled()
  }
}
export const Disconnected: Story = {
  args: { state: 'disconnected' },
  play: async () => {
    await expect(await screen.findByText('Connect your Jira site')).toBeVisible()
    const connect = screen.getByRole('button', { name: 'Connect Jira' })
    await userEvent.click(connect)
    const dialog = await jiraDialog()
    await userEvent.type(screen.getByLabelText('API token'), 'preview-token')
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    await userEvent.click(connect)
    const reopened = await jiraDialog()
    await expect(screen.getByLabelText('API token')).toHaveValue('')
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(reopened).not.toBeInTheDocument())
  }
}
export const List: Story = {
  args: { state: 'list' },
  play: async () => {
    await expect(await screen.findByRole('heading', { name: jiraIssueTitle })).toBeVisible()
    await expect(screen.getByText('3 shown')).toBeVisible()
  }
}
export const Scope: Story = {
  args: { state: 'scope' },
  play: async () => {
    await userEvent.click(await screen.findByRole('combobox', { name: 'Jira project' }))
    await userEvent.click(await screen.findByText('HBR · Harbor Mobile'))
    await expect(
      await screen.findByRole('heading', { name: 'Sort archived workspaces' })
    ).toBeVisible()
    await expect(screen.queryByRole('heading', { name: jiraIssueTitle })).not.toBeInTheDocument()
  }
}
export const Search: Story = {
  args: { state: 'search' },
  play: async () => {
    await expect(await searchBox()).toHaveValue('importer')
    await expect(screen.getByRole('heading', { name: 'Show importer progress' })).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'Clear search' }))
    await userEvent.type(await searchBox(), 'ATLAS-41{Enter}')
    await expect(await screen.findByRole('heading', { name: jiraIssueTitle })).toBeVisible()
    await expect(
      screen.queryByRole('heading', { name: 'Show importer progress' })
    ).not.toBeInTheDocument()
  }
}
export const JqlTextFallback: Story = {
  args: { state: 'fallback' },
  play: async () => {
    await expect(await screen.findByText(/Showing text matches/)).toBeVisible()
    await expect(screen.getByText('Status “importer” does not exist.')).toBeVisible()
    await expect(screen.getByRole('heading', { name: 'Show importer progress' })).toBeVisible()
  }
}
export const NoLinkedIssues: Story = {
  args: { state: 'linked' },
  play: async () => {
    await expect(
      await screen.findByText('Link a Jira issue to a workspace, or choose another view.')
    ).toBeVisible()
    await expect(screen.getByRole('button', { name: 'Has Workspace' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
  }
}
export const StatusFilters: Story = {
  args: { state: 'status' },
  play: async () => {
    await expect(
      await screen.findByRole('textbox', { name: 'Status filter JQL' })
    ).toHaveDisplayValue(/In Progress/)
    await userEvent.click(screen.getByRole('button', { name: 'Clear statuses' }))
    await expect(await screen.findByRole('heading', { name: jiraIssueTitle })).toBeVisible()
  }
}
export const SavedFilter: Story = {
  args: { state: 'saved' },
  play: async () => {
    await expect(await searchBox()).toHaveValue(savedFilter.jql)
    await userEvent.click(screen.getByRole('button', { name: 'Saved filters' }))
    await waitFor(() =>
      expect(screen.getByRole('option', { name: /Importer review/ })).toBeVisible()
    )
  }
}
export const SaveFilter: Story = {
  args: { state: 'saved' },
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'Saved filters' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Save current filter' }))
    await waitFor(() =>
      expect(screen.getByRole('dialog', { name: 'Save Jira filter' })).toBeVisible()
    )
    const dialog = screen.getByRole('dialog', { name: 'Save Jira filter' })
    await userEvent.type(screen.getByRole('textbox', { name: 'Name' }), 'Weekly Jira review')
    await userEvent.click(screen.getByRole('button', { name: 'Save filter' }))
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    await userEvent.click(await screen.findByRole('button', { name: 'Saved filters' }))
    await waitFor(() =>
      expect(screen.getByRole('option', { name: /Weekly Jira review/ })).toBeVisible()
    )
  }
}
export const NoSavedFilters: Story = {
  args: { state: 'saved-empty' },
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'Saved filters' }))
    await waitFor(() => expect(screen.getByText('No saved filters yet.')).toBeVisible())
  }
}
export const SavedFiltersUnavailable: Story = {
  args: { state: 'saved-failure' },
  play: async () => {
    await expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not load saved Jira filters.'
    )
    await userEvent.click(screen.getByRole('button', { name: 'Saved filters' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
    await waitFor(() =>
      expect(screen.getByRole('option', { name: /Importer review/ })).toBeVisible()
    )
  }
}
export const SiteScope: Story = {
  args: { state: 'scope' },
  play: async () => {
    const value = await screen.findByText('All Jira sites')
    const trigger = value.closest('button[role="combobox"]')
    if (!trigger) {
      throw new Error('Missing Jira site selector')
    }
    await userEvent.click(trigger)
    await userEvent.click(await screen.findByRole('option', { name: 'Harbor' }))
    await expect(
      await screen.findByRole('heading', { name: 'Sort archived workspaces' })
    ).toBeVisible()
    await expect(screen.queryByRole('heading', { name: jiraIssueTitle })).not.toBeInTheDocument()
  }
}
export const JiraFavourites: Story = {
  args: { state: 'favourites' },
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'Jira favourites' }))
    await userEvent.click(await screen.findByRole('option', { name: 'Atlas importer' }))
    await expect(
      await screen.findByRole('button', { name: 'Jira favourites: Atlas importer' })
    ).toBeVisible()
    await expect(screen.getByRole('heading', { name: 'Show importer progress' })).toBeVisible()
  }
}
export const NoMatches: Story = {
  args: { state: 'empty' },
  play: async () => {
    await expect(await screen.findByText('No Jira issues found')).toBeVisible()
    await expect(screen.getByText('Try different search terms or JQL.')).toBeVisible()
  }
}
export const LoadFailed: Story = {
  args: { state: 'failure' },
  play: async () => {
    await expect(await screen.findByText(/Jira had a server error/)).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'Details' }))
    await expect(await screen.findByText('Jira returned Service Unavailable.')).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'Refresh Jira issues' }))
    await expect(await screen.findByRole('heading', { name: jiraIssueTitle })).toBeVisible()
  }
}
export const PermissionDenied: Story = {
  args: { state: 'permission' },
  play: async () => {
    await expect(await screen.findByText(/Jira denied access to this issue search/)).toBeVisible()
  }
}
export const Loading: Story = {
  args: { state: 'loading' },
  play: async () => {
    await expect(await screen.findByRole('button', { name: 'Refresh Jira issues' })).toBeDisabled()
    await expect(screen.queryByText('No Jira issues found')).not.toBeInTheDocument()
  }
}
