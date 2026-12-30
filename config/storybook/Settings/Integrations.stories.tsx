import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import { useAppStore } from '@/store'
import { environmentDefaults, storyEnvironment } from '../environment'
import { setupSettings } from '../Setup/setup-data'
import { SettingsFixture, settingsBridge } from './setup-data'

const meta = {
  title: 'Settings/Integrations',
  component: SettingsFixture,
  args: { environment: environmentDefaults },
  parameters: { layout: 'fullscreen' },
  render: ({ store }, { globals }) => (
    <SettingsFixture
      environment={storyEnvironment(globals)}
      store={{
        settingsNavigationTarget: { pane: 'integrations', repoId: null },
        ...store
      }}
    />
  )
} satisfies Meta<typeof SettingsFixture>
export default meta
type Story = StoryObj<typeof meta>

export const DisconnectedProviders: Story = {
  play: async ({ canvas, canvasElement, userEvent }) => {
    await waitFor(() => expect(canvas.getByText('Review providers')).toBeVisible())
    await expect(canvas.getByRole('button', { name: 'Install GitHub CLI' })).toBeVisible()
    await userEvent.click(await canvas.findByRole('button', { name: 'Connect Jira' }))
    const body = within(canvasElement.ownerDocument.body)
    const dialog = await waitFor(async () => {
      const node = body.getByRole('dialog', { name: 'Connect Jira site' })
      await expect(node).toBeVisible()
      return node
    })
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
  }
}

const connected = {
  git: { installed: true },
  gh: { installed: true, authenticated: true },
  glab: { installed: true, authenticated: false }
}

export const ConnectedReviewProvider: Story = {
  args: { store: { preflightStatus: connected } },
  play: async ({ canvas }) => {
    await waitFor(() => expect(canvas.getByText('Connected')).toBeVisible())
    await expect(canvas.getByText('Not authenticated', { exact: true })).toBeVisible()
  }
}

export const CheckingReviewProviders: Story = {
  args: { store: { preflightStatusLoading: true } },
  play: async ({ canvas }) => {
    await waitFor(() => expect(canvas.getByText('Review providers')).toBeVisible())
    await expect(
      canvas.queryByRole('button', { name: 'Install GitHub CLI' })
    ).not.toBeInTheDocument()
  }
}

export const RetryReviewProvider: Story = {
  args: {
    store: {
      preflightStatusError: 'Connection to the fixture host failed',
      refreshPreflightStatus: async ({ force } = {}) => {
        if (force) {
          useAppStore.setState({ preflightStatusError: null, preflightStatus: connected })
        }
      }
    }
  },
  play: async ({ canvas, userEvent }) => {
    const unavailable = await waitFor(async () => {
      const node = canvas.getByText('GitHub CLI status is not available in this runtime yet.')
      await expect(node).toBeVisible()
      return node
    })
    await userEvent.click(canvas.getAllByRole('button', { name: 'Re-check' })[0])
    await waitFor(() => expect(canvas.getByText('Connected')).toBeVisible())
    await expect(unavailable).not.toBeInTheDocument()
  }
}

const jiraViewer = {
  accountId: 'reviewer',
  displayName: 'River Ortiz',
  email: 'river@example.invalid'
}

export const ConnectedTaskProvider: Story = {
  render: (_, { globals }) => (
    <SettingsFixture
      environment={storyEnvironment(globals)}
      store={{ settingsNavigationTarget: { pane: 'integrations', repoId: null } }}
      api={settingsBridge({
        jira: {
          connected: true,
          viewer: jiraViewer,
          sites: [
            {
              id: 'studio-jira',
              accountId: jiraViewer.accountId,
              email: jiraViewer.email,
              displayName: 'Studio Jira',
              siteUrl: 'https://jira.example.invalid'
            }
          ]
        }
      })}
    />
  ),
  play: async ({ canvas, userEvent }) => {
    await waitFor(() => expect(canvas.getByText('Studio Jira')).toBeVisible())
    await userEvent.click(canvas.getByRole('button', { name: 'Test' }))
    await waitFor(() => expect(canvas.getByText('Verified')).toBeVisible())
  }
}

export const EmptyProviderAccounts: Story = {
  args: { store: { settingsNavigationTarget: { pane: 'accounts', repoId: null } } },
  play: async ({ canvas }) => {
    await waitFor(async () => {
      await expect(canvas.getByText(/No managed Claude accounts for/)).toBeVisible()
      await expect(canvas.getByText(/No managed Codex accounts for/)).toBeVisible()
    })
  }
}

export const ProviderAccountsHostUnavailable: Story = {
  render: (_, { globals }) => {
    const environment = storyEnvironment(globals)
    return (
      <SettingsFixture
        environment={environment}
        store={{
          settings: {
            ...setupSettings(environment.theme),
            activeRuntimeEnvironmentId: 'removed-build-host'
          },
          settingsNavigationTarget: { pane: 'accounts', repoId: null }
        }}
      />
    )
  },
  play: async ({ canvas }) => {
    await waitFor(() => expect(canvas.getByText(/This server is no longer saved/)).toBeVisible())
    await expect(canvas.getByRole('combobox', { name: 'Host' })).toBeVisible()
  }
}
