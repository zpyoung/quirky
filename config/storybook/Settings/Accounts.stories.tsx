import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import { AccountsPane } from '@/components/settings/AccountsPane'
import { SettingsHostScopeUnavailableNotice } from '@/components/settings/SettingsHostScopePicker'
import {
  emptyClaudeAccountsState,
  emptyCodexAccountsState
} from '@/runtime/runtime-provider-accounts-client'
import type { ClaudeManagedAccountSummary } from '../../../src/shared/managed-account-types'
import { fixtureTime, installAiFixture, localHost, useAiFixture, useAiSettings } from './ai-data'

const accounts: ClaudeManagedAccountSummary[] = [
  {
    id: 'personal',
    email: 'personal@example.test',
    displayName: 'Personal Claude',
    authMethod: 'subscription-oauth',
    createdAt: fixtureTime,
    updatedAt: fixtureTime,
    lastAuthenticatedAt: fixtureTime
  },
  {
    id: 'team',
    email: 'team@example.test',
    displayName: 'Studio Claude',
    authMethod: 'subscription-oauth',
    createdAt: fixtureTime,
    updatedAt: fixtureTime,
    lastAuthenticatedAt: fixtureTime
  }
]

function Accounts({ configured }: { configured: boolean }) {
  const props = useAiSettings({ claudeAccountSwitchRunningSessions: 'keep' })
  const ready = useAiFixture(() => {
    const codex = emptyCodexAccountsState()
    let claude = configured
      ? {
          ...emptyClaudeAccountsState(),
          accounts,
          activeAccountId: 'personal',
          activeAccountIdsByRuntime: { host: 'personal', wsl: {} }
        }
      : emptyClaudeAccountsState()
    return installAiFixture(
      {
        settings: props.settings,
        settingsSearchQuery: '',
        fetchInactiveClaudeAccountUsage: async () => {},
        fetchInactiveCodexAccountUsage: async () => {},
        fetchSettings: async () => {},
        recordFeatureInteraction: async () => {}
      },
      {
        'accounts.list': () => ({ claude, codex, rateLimits: null }),
        'accounts.listData': () => ({
          opencode: { accounts: [], activeAccountId: null },
          devin: { accounts: [], activeAccountId: null }
        }),
        'accounts.antigravityList': () => ({
          accounts: [],
          activeAccountId: null,
          selectedAccountId: null,
          currentAccount: null
        }),
        'accounts.selectClaude': (params) => {
          const accountId =
            typeof params === 'object' && params !== null && 'accountId' in params
              ? params.accountId
              : undefined
          if (
            accountId !== null &&
            (typeof accountId !== 'string' || !claude.accounts.some(({ id }) => id === accountId))
          ) {
            throw new Error('Unknown fixture account')
          }
          claude = {
            ...claude,
            activeAccountId: accountId,
            activeAccountIdsByRuntime: { host: accountId, wsl: {} }
          }
          return claude
        }
      },
      {
        codexAccounts: {
          getPendingLoginUrl: async () => null,
          onPendingLoginUrlChanged: () => () => {}
        },
        minimaxCredentials: {
          getStatus: async () => ({
            configured: false,
            cookieConfigured: false,
            apiKeyConfigured: false,
            cookieProtection: null,
            apiKeyProtection: null
          })
        },
        zcodePlanCredentials: {
          getStatus: async () => ({
            apiKeyConfigured: false,
            zcodeCliConfigured: false,
            apiKeyProtection: null
          })
        },
        codexConfigSync: {
          status: async () => ({
            state: 'synced',
            reason: null,
            systemConfigPath: '/storybook/.codex/config.toml'
          })
        },
        cursorAccounts: {
          getStatus: async () => ({
            signedIn: false,
            email: null,
            displayName: null,
            credentialSource: null,
            planType: null,
            tokenFresh: false,
            error: null
          })
        },
        grokAccounts: {
          getStatus: async () => ({
            signedIn: false,
            email: null,
            teamId: null,
            tokenFresh: false,
            error: null
          })
        },
        opencodeGoCredentials: { getStatus: async () => ({ apiKeyConfigured: false }) }
      }
    )
  })
  return ready ? <AccountsPane {...props} hostScope={localHost} /> : null
}

const meta = {
  title: 'Settings/Accounts',
  parameters: { layout: 'padded' },
  decorators: [
    (Story) => (
      <div className="mx-auto max-w-4xl">
        <Story />
      </div>
    )
  ]
} satisfies Meta
export default meta

type Story = StoryObj<typeof meta>

export const ExistingProviderLogins: Story = {
  render: () => <Accounts configured={false} />,
  async play({ canvas }) {
    await expect(canvas.getByRole('button', { name: /System default.*Claude login/ })).toBeVisible()
    await expect(canvas.queryByRole('button', { name: /Studio Claude/ })).not.toBeInTheDocument()
  }
}

export const SwitchSavedAccount: Story = {
  render: () => <Accounts configured />,
  async play({ canvas, userEvent }) {
    const personal = await canvas.findByRole('button', {
      name: /^Personal Claude This device (?:Active )?personal@example\.test\b/
    })
    const studio = canvas.getByRole('button', {
      name: /^Studio Claude This device (?:Active )?team@example\.test\b/
    })
    await expect(within(personal).getByText('Active')).toBeVisible()
    studio.focus()
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(within(studio).getByText('Active')).toBeVisible())
    await expect(within(personal).queryByText('Active')).not.toBeInTheDocument()
    await waitFor(() => expect(personal).toBeEnabled())
    await userEvent.click(personal)
    await waitFor(() => expect(within(personal).getByText('Active')).toBeVisible())
  }
}

export const HostUnavailable: Story = {
  render: () => <SettingsHostScopeUnavailableNotice />,
  async play({ canvas }) {
    await expect(canvas.getByText(/^This server is no longer saved/)).toBeVisible()
  }
}
