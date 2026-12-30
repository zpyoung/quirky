import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import { RemoteStatsPane, StatsPane } from '@/components/stats/StatsPane'
import { ClaudeUsagePane } from '@/components/stats/ClaudeUsagePane'
import { CodexUsagePane } from '@/components/stats/CodexUsagePane'
import { GrokUsagePane } from '@/components/stats/GrokUsagePane'
import { MuseUsagePane } from '@/components/stats/MuseUsagePane'
import { OpenCodeUsagePane } from '@/components/stats/OpenCodeUsagePane'
import { SettingsHostScopeUnavailableNotice } from '@/components/settings/SettingsHostScopePicker'
import { clearRuntimeCompatibilityCache } from '@/runtime/runtime-rpc-client'
import { useAppStore } from '@/store'
import type { StatsSummary } from '../../../src/shared/process-stats-types'
import type { CodexUsageScanState, CodexUsageSummary } from '../../../src/shared/codex-usage-types'
import { RUNTIME_PROTOCOL_VERSION } from '../../../src/shared/protocol-version'
import { storyEnvironment, type StoryEnvironment } from '../environment'
import { usageAnalyticsFixture, useInterfaceFixture, type UsageScan } from './interface-data'

const timestamp = Date.UTC(2026, 10, 5, 12)
const activity: StatsSummary = {
  totalAgentsSpawned: 24,
  totalPRsCreated: 7,
  totalAgentTimeMs: 7_320_000,
  firstEventAt: timestamp
}
const noActivity: StatsSummary = {
  totalAgentsSpawned: 0,
  totalPRsCreated: 0,
  totalAgentTimeMs: 0,
  firstEventAt: null
}
const codexScan: CodexUsageScanState = {
  enabled: true,
  isScanning: false,
  lastScanStartedAt: timestamp,
  lastScanCompletedAt: timestamp,
  lastScanError: null,
  hasAnyCodexData: false
}
const codexSummary: CodexUsageSummary = {
  scope: 'quirky',
  range: '30d',
  sessions: 4,
  events: 22,
  inputTokens: 35_000,
  cachedInputTokens: 7_500,
  outputTokens: 7_000,
  reasoningOutputTokens: 1_200,
  totalTokens: 42_000,
  estimatedCostUsd: 0.18,
  hasUnpricedModels: false,
  topModel: 'gpt-5',
  topProject: 'Design system',
  hasAnyCodexData: true
}

type Provider = 'overview' | 'claude' | 'codex' | 'opencode' | 'muse' | 'grok'
type LocalUsageProvider = 'Claude' | 'OpenCode' | 'Muse'

function StatsFixture({
  provider = 'overview',
  scan = 'disabled',
  data = 'typical',
  grokConfigured = false
}: {
  provider?: Provider
  scan?: UsageScan
  data?: StoryEnvironment['data']
  grokConfigured?: boolean
}) {
  const ready = useInterfaceFixture(() => {
    const succeed = async () => {}
    const setCodexUsageEnabled = async (enabled: boolean) => {
      useAppStore.setState({ codexUsageScanState: { ...codexScan, enabled } })
    }
    const codexUsageScanState =
      provider !== 'codex' || scan === 'disabled'
        ? null
        : {
            ...codexScan,
            isScanning: scan === 'running',
            lastScanCompletedAt: scan === 'running' ? null : timestamp,
            lastScanError: scan === 'failed' ? 'Unable to read the Codex usage logs.' : null,
            hasAnyCodexData: scan === 'populated'
          }
    const analytics = usageAnalyticsFixture(provider, scan)
    return {
      api: analytics.api,
      store: {
        ...analytics.store,
        statsSummary: data === 'empty' ? noActivity : activity,
        fetchStatsSummary: succeed,
        recordFeatureInteraction: succeed,
        codexUsageScanState,
        codexUsageSummary: codexUsageScanState?.hasAnyCodexData ? codexSummary : null,
        codexUsageDaily: [],
        codexUsageModelBreakdown: [],
        codexUsageProjectBreakdown: [],
        codexUsageRecentSessions: [],
        codexUsageScope: 'quirky',
        codexUsageRange: '30d',
        fetchCodexUsage: succeed,
        enableCodexUsage: () => setCodexUsageEnabled(true),
        setCodexUsageEnabled,
        setCodexUsageScope: async (scope) => useAppStore.setState({ codexUsageScope: scope }),
        setCodexUsageRange: async (range) => useAppStore.setState({ codexUsageRange: range }),
        refreshCodexUsage: async () => {
          useAppStore.setState({
            codexUsageScanState: { ...codexScan, hasAnyCodexData: true },
            codexUsageSummary: codexSummary
          })
        },
        rateLimits: {
          ...useAppStore.getInitialState().rateLimits,
          grokAuthConfigured: grokConfigured,
          grok: grokConfigured
            ? {
                provider: 'grok',
                session: null,
                updatedAt: timestamp,
                error: null,
                status: 'ok',
                weekly: {
                  usedPercent: 37,
                  windowMinutes: 10_080,
                  resetsAt: null,
                  resetDescription: 'Friday'
                }
              }
            : null
        },
        refreshGrokRateLimits: async () => {
          useAppStore.setState((state) => {
            const { grok } = state.rateLimits
            return grok?.weekly
              ? {
                  rateLimits: {
                    ...state.rateLimits,
                    grok: { ...grok, weekly: { ...grok.weekly, usedPercent: 43 } }
                  }
                }
              : state
          })
        },
        openSettingsPage: () => {},
        openSettingsTarget: () => {}
      }
    }
  })
  if (!ready) {
    return null
  }
  switch (provider) {
    case 'claude':
      return <ClaudeUsagePane />
    case 'codex':
      return <CodexUsagePane />
    case 'opencode':
      return <OpenCodeUsagePane />
    case 'muse':
      return <MuseUsagePane />
    case 'grok':
      return <GrokUsagePane />
    case 'overview':
      return <StatsPane />
  }
}

function RemoteFixture({ mode }: { mode: 'ready' | 'empty' | 'waiting' | 'unavailable' }) {
  const environmentId = `storybook-stats-${mode}`
  const ready = useInterfaceFixture(() => ({
    api: {
      runtimeEnvironments: {
        call: async ({ method }) => ({
          id: 'status',
          ok: true,
          _meta: { runtimeId: environmentId },
          result:
            method === 'status.get'
              ? { runtimeId: environmentId, runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION }
              : undefined
        }),
        subscribe: async (_request, callbacks) => {
          if (mode === 'unavailable') {
            throw new Error('Host is offline.')
          }
          if (mode !== 'waiting') {
            queueMicrotask(() =>
              callbacks.onResponse({
                id: 'summary',
                ok: true,
                _meta: { runtimeId: environmentId },
                result: mode === 'empty' ? noActivity : activity
              })
            )
          }
          return { unsubscribe: () => {}, sendBinary: () => {} }
        },
        cancelSubscription: async () => {}
      }
    },
    cleanup: () => clearRuntimeCompatibilityCache(environmentId)
  }))
  return ready ? (
    <RemoteStatsPane environmentId={environmentId} hostName="Studio Workstation" />
  ) : null
}

const meta = {
  title: 'Settings/Stats & Usage',
  component: StatsPane,
  decorators: [
    (Story) => (
      <div className="mx-auto max-w-5xl p-6">
        <Story />
      </div>
    )
  ]
} satisfies Meta<typeof StatsPane>
export default meta
type Story = StoryObj
type Play = NonNullable<Story['play']>

function expectPendingUsage(provider: LocalUsageProvider): Play {
  return async ({ canvas }) => {
    await expect(
      await canvas.findByRole('heading', { name: `${provider} Usage Tracking` })
    ).toBeVisible()
    await expect(
      canvas.queryByRole('switch', { name: `Enable ${provider} usage analytics` })
    ).not.toBeInTheDocument()
    await expect(
      canvas.queryByRole('button', { name: `Refresh ${provider} usage` })
    ).not.toBeInTheDocument()
  }
}

function expectEmptyUsage(provider: LocalUsageProvider): Play {
  return async ({ canvas }) => {
    await expect(
      await canvas.findByText(`No local ${provider} usage found yet for this scope.`)
    ).toBeVisible()
    await expect(
      canvas.getByRole('switch', { name: `Enable ${provider} usage analytics` })
    ).toBeChecked()
  }
}

function recoverUsage(provider: LocalUsageProvider, sessionCount: string): Play {
  return async ({ canvas, userEvent }) => {
    const message = `Unable to read the ${provider} usage logs.`
    await expect(await canvas.findByText(message, { exact: false })).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: `Refresh ${provider} usage` }))
    await expect(await canvas.findByText(sessionCount)).toBeVisible()
    await expect(canvas.queryByText(message, { exact: false })).not.toBeInTheDocument()
  }
}

export const UsageOverview: Story = {
  render: (_args, { globals }) => <StatsFixture data={storyEnvironment(globals).data} />,
  play: async ({ canvas, canvasElement, userEvent }) => {
    await expect(await canvas.findByRole('heading', { name: 'Usage Overview' })).toBeVisible()
    await userEvent.click(
      canvas.getByRole('button', { name: 'Usage analytics provider: Overview' })
    )
    await userEvent.click(
      await within(canvasElement.ownerDocument.body).findByRole('menuitem', { name: 'Codex' })
    )
    await expect(await canvas.findByRole('heading', { name: 'Codex Usage Tracking' })).toBeVisible()
    await userEvent.click(canvas.getByRole('switch', { name: 'Enable Codex usage analytics' }))
    await expect(
      await canvas.findByText('No local Codex usage found yet for this scope.')
    ).toBeVisible()
  }
}

export const NoLocalActivity: Story = {
  render: () => <StatsFixture data="empty" />,
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('Start your first agent to begin tracking')).toBeVisible()
  }
}

export const ClaudeUsageDisabled: Story = {
  render: () => <StatsFixture provider="claude" />,
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByRole('heading', { name: 'Claude Usage Tracking' })
    ).toBeVisible()
  }
}

export const ClaudeUsageScanning: Story = {
  render: () => <StatsFixture provider="claude" scan="running" />,
  play: expectPendingUsage('Claude')
}

export const ClaudeUsageEmpty: Story = {
  render: () => <StatsFixture provider="claude" scan="empty" />,
  play: expectEmptyUsage('Claude')
}

export const ClaudeUsageScanFailed: Story = {
  render: () => <StatsFixture provider="claude" scan="failed" />,
  play: recoverUsage('Claude', '1 / 12')
}

export const ClaudeUsagePopulated: Story = {
  render: () => <StatsFixture provider="claude" scan="populated" />,
  play: async ({ canvas, canvasElement, userEvent }) => {
    await expect(await canvas.findByText('1 / 12')).toBeVisible()
    await expect(await canvas.findByRole('cell', { name: 'claude-sonnet-4-6' })).toBeVisible()

    const portal = within(canvasElement.ownerDocument.body)
    const filters = canvas.getByRole('button', { name: 'Claude usage options' })
    filters.focus()
    await userEvent.keyboard('{Enter}')
    await expect(
      await portal.findByRole('menuitemradio', { name: 'Last 30 days' })
    ).toHaveAttribute('aria-checked', 'true')
    await userEvent.click(portal.getByRole('menuitemradio', { name: 'Last 7 days' }))
    await expect(await canvas.findByText(/• Last 7 days/)).toBeVisible()
    await userEvent.click(filters)
    await userEvent.click(await portal.findByRole('menuitemradio', { name: 'Last 30 days' }))
    await expect(await canvas.findByText(/• Last 30 days/)).toBeVisible()
  }
}

export const ClaudeUsageSharePreview: Story = {
  render: () => <StatsFixture provider="claude" scan="populated" />,
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Share usage' }))
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(() => expect(body.getByRole('dialog', { name: 'Share usage' })).toBeVisible())
  }
}

export const OpenCodeUsageDisabled: Story = {
  render: () => <StatsFixture provider="opencode" />,
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByRole('heading', { name: 'OpenCode Usage Tracking' })
    ).toBeVisible()
  }
}

export const OpenCodeUsageScanning: Story = {
  render: () => <StatsFixture provider="opencode" scan="running" />,
  play: expectPendingUsage('OpenCode')
}

export const OpenCodeUsageEmpty: Story = {
  render: () => <StatsFixture provider="opencode" scan="empty" />,
  play: expectEmptyUsage('OpenCode')
}

export const OpenCodeUsageScanFailed: Story = {
  render: () => <StatsFixture provider="opencode" scan="failed" />,
  play: recoverUsage('OpenCode', '1 / 22')
}

export const OpenCodeUsagePopulated: Story = {
  render: () => <StatsFixture provider="opencode" scan="populated" />,
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('1 / 22')).toBeVisible()
    await expect(await canvas.findByRole('cell', { name: 'gpt-5' })).toBeVisible()
    await expect(canvas.getByText('Recorded cost')).toBeVisible()
  }
}

export const MuseUsageDisabled: Story = {
  render: () => <StatsFixture provider="muse" />,
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('heading', { name: 'Muse Usage Tracking' })).toBeVisible()
  }
}

export const MuseUsageScanning: Story = {
  render: () => <StatsFixture provider="muse" scan="running" />,
  play: expectPendingUsage('Muse')
}

export const MuseUsageEmpty: Story = {
  render: () => <StatsFixture provider="muse" scan="empty" />,
  play: async ({ canvas, userEvent }) => {
    const emptyMessage = 'No local Muse usage found yet for this scope.'
    const switchName = 'Enable Muse usage analytics'
    await expect(await canvas.findByText(emptyMessage)).toBeVisible()
    await userEvent.click(canvas.getByRole('switch', { name: switchName }))
    await expect(
      await canvas.findByText(
        'Reads local Muse session logs to show token, model, and session stats.'
      )
    ).toBeVisible()
    await expect(canvas.getByRole('switch', { name: switchName })).not.toBeChecked()
    await userEvent.click(canvas.getByRole('switch', { name: switchName }))
    await expect(await canvas.findByText(emptyMessage)).toBeVisible()
    await expect(canvas.getByRole('switch', { name: switchName })).toBeChecked()
  }
}

export const MuseUsageScanFailed: Story = {
  render: () => <StatsFixture provider="muse" scan="failed" />,
  play: recoverUsage('Muse', '1 / 16')
}

export const MuseUsagePopulated: Story = {
  render: () => <StatsFixture provider="muse" scan="populated" />,
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('1 / 16')).toBeVisible()
    await expect(await canvas.findByRole('cell', { name: 'gemini-3-pro' })).toBeVisible()
    await expect(
      canvas.getByText(
        'Muse session logs record tokens but not cost, so no cost estimate is shown.'
      )
    ).toBeVisible()
  }
}

export const GrokAccountRequired: Story = {
  render: () => <StatsFixture provider="grok" />,
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('button', { name: 'Set up in Accounts' })).toBeVisible()
  }
}

export const GrokSubscriptionUsage: Story = {
  render: () => <StatsFixture provider="grok" grokConfigured />,
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByText('37%')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Refresh Grok usage' }))
    await expect(await canvas.findByText('43%')).toBeVisible()
  }
}

export const CodexUsageScanning: Story = {
  render: () => <StatsFixture provider="codex" scan="running" />,
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('heading', { name: 'Codex Usage Tracking' })).toBeVisible()
    await expect(
      canvas.queryByRole('button', { name: 'Refresh Codex usage' })
    ).not.toBeInTheDocument()
  }
}

export const CodexUsageEmpty: Story = {
  render: () => <StatsFixture provider="codex" scan="empty" />,
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByText('No local Codex usage found yet for this scope.')
    ).toBeVisible()
  }
}

export const CodexUsageScanFailed: Story = {
  render: () => <StatsFixture provider="codex" scan="failed" />,
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByText(/Unable to read the Codex usage logs/)).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Refresh Codex usage' }))
    await expect(await canvas.findByText('4 / 22')).toBeVisible()
  }
}

export const CodexUsagePopulated: Story = {
  render: () => <StatsFixture provider="codex" scan="populated" />,
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('4 / 22')).toBeVisible()
  }
}

export const RemoteActivity: Story = {
  render: () => <RemoteFixture mode="ready" />,
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('Agents spawned')).toBeVisible()
    await expect(
      canvas.getByText('Token analytics are not available for remote hosts.')
    ).toBeVisible()
  }
}

export const RemoteNoActivity: Story = {
  render: () => <RemoteFixture mode="empty" />,
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('Start your first agent to begin tracking')).toBeVisible()
  }
}

export const RemoteLoading: Story = {
  render: () => <RemoteFixture mode="waiting" />,
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('status')).toHaveTextContent('Reading host stats…')
  }
}

export const RemoteUnavailable: Story = {
  render: () => <RemoteFixture mode="unavailable" />,
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('Stats are unavailable from this host.')).toBeVisible()
  }
}

export const RemoteHostRemoved: Story = {
  render: () => <SettingsHostScopeUnavailableNotice />,
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(/This server is no longer saved/)).toBeVisible()
  }
}
