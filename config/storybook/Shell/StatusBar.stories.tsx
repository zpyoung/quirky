import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, fireEvent, waitFor, within } from 'storybook/test'
import { StatusBar } from '@/components/status-bar/StatusBar'
import { useAppStore } from '@/store'
import type { MemorySnapshot } from '../../../src/shared/process-stats-types'
import type { ProviderRateLimits } from '../../../src/shared/rate-limit-types'
import type { StatusBarItem } from '../../../src/shared/ui-chrome-types'
import type { WorkspacePortScanResult } from '../../../src/shared/workspace-ports'
import { installShellApi, useShellFixture, worktreeId } from './tab-data'

const noop = () => undefined
const subscribe = () => noop
const mib = 1024 * 1024
const memory: MemorySnapshot = {
  app: {
    main: { cpu: 2, memory: 90 * mib },
    renderer: { cpu: 4, memory: 156 * mib },
    other: { cpu: 0, memory: 10 * mib },
    cpu: 6,
    memory: 256 * mib,
    history: [220 * mib, 247 * mib, 256 * mib]
  },
  worktrees: [],
  host: {
    totalMemory: 16384 * mib,
    freeMemory: 8192 * mib,
    availableMemory: 8192 * mib,
    usedMemory: 8192 * mib,
    availableMemorySource: 'proc-meminfo',
    memoryUsagePercent: 50,
    cpuCoreCount: 8,
    loadAverage1m: 1.2
  },
  processMemoryMetric: 'rss',
  totalMemory: 256 * mib,
  totalCpu: 6,
  collectedAt: 1
}

const activePorts: WorkspacePortScanResult['ports'] = [
  {
    id: 'storybook-vite',
    kind: 'workspace',
    bindHost: '127.0.0.1',
    connectHost: 'localhost',
    port: 3000,
    processName: 'vite',
    protocol: 'http',
    owner: {
      worktreeId,
      repoId: 'storybook-project',
      displayName: 'Dashboard',
      path: '/storybook/dashboard',
      confidence: 'cwd'
    }
  },
  {
    id: 'storybook-postgres',
    kind: 'external',
    bindHost: '127.0.0.1',
    connectHost: 'localhost',
    port: 5432,
    processName: 'postgres',
    protocol: 'unknown'
  }
]

const unavailableUsage = (provider: ProviderRateLimits['provider']): ProviderRateLimits => ({
  provider,
  status: 'unavailable',
  error: null,
  updatedAt: 1,
  session: null,
  weekly: null
})

type StatusScenario =
  | 'overview'
  | 'empty-usage'
  | 'quota'
  | 'ports'
  | 'empty-ports'
  | 'scanning'
  | 'scan-unavailable'
  | 'resource'
  | 'daemon-outage'

function StatusFixture({ scenario }: { scenario: StatusScenario }) {
  const resource =
    scenario === 'resource' || scenario === 'daemon-outage' || scenario === 'overview'
  const outage = scenario === 'daemon-outage'
  const usage = scenario === 'quota'
  const scanKey = 'local:all'
  const portScan: WorkspacePortScanResult = {
    platform: 'linux',
    scannedAt: 1,
    ports: scenario === 'ports' || scenario === 'overview' ? activePorts : [],
    ...(scenario === 'scan-unavailable' ? { unavailableReason: 'Permission denied' } : {})
  }
  const ready = useShellFixture(
    () => {
      const items: StatusBarItem[] = []
      if (resource) {
        items.push('resource-usage')
      }
      if (usage) {
        items.push('claude')
      }
      if (
        scenario === 'overview' ||
        scenario === 'ports' ||
        scenario === 'empty-ports' ||
        scenario === 'scanning' ||
        scenario === 'scan-unavailable'
      ) {
        items.push('ports')
      }
      const scan = { key: scanKey, result: portScan }
      return {
        activeWorktreeId: null,
        ...(scenario === 'empty-usage' ? { settings: null } : {}),
        statusBarVisible: true,
        statusBarItems: items,
        workspacePortScan: scan,
        workspacePortScansByKey: { [scanKey]: portScan },
        workspacePortScanRefreshing: scenario === 'scanning',
        memorySnapshot: resource && !outage ? memory : null,
        memorySnapshotError: null,
        workspaceSessionReady: resource,
        usageEmptyStateDismissed: scenario !== 'empty-usage',
        dismissUsageEmptyState: () => useAppStore.setState({ usageEmptyStateDismissed: true }),
        detectedAgentIds: usage ? ['claude'] : [],
        ensureDetectedAgents: async () => (usage ? ['claude'] : []),
        refreshDetectedAgents: async () => (usage ? ['claude'] : []),
        refreshRateLimits: async () => {},
        recordFeatureInteraction: async () => {},
        rateLimits: {
          ...useAppStore.getInitialState().rateLimits,
          codex: unavailableUsage('codex'),
          gemini: unavailableUsage('gemini'),
          opencodeGo: unavailableUsage('opencode-go'),
          kimi: unavailableUsage('kimi'),
          antigravity: unavailableUsage('antigravity'),
          minimax: unavailableUsage('minimax'),
          grok: unavailableUsage('grok'),
          cursor: unavailableUsage('cursor'),
          zcode: unavailableUsage('zcode'),
          claude: usage
            ? {
                provider: 'claude',
                status: 'ok',
                error: null,
                updatedAt: 1,
                session: {
                  usedPercent: 42,
                  windowMinutes: 300,
                  resetsAt: null,
                  resetDescription: null
                },
                weekly: {
                  usedPercent: 66,
                  windowMinutes: 10080,
                  resetsAt: null,
                  resetDescription: null
                }
              }
            : unavailableUsage('claude')
        },
        toggleStatusBarItem: (item) =>
          useAppStore.setState((state) => ({
            statusBarItems: state.statusBarItems.includes(item)
              ? state.statusBarItems.filter((entry) => entry !== item)
              : [...state.statusBarItems, item]
          }))
      }
    },
    () => {
      let snapshotUnavailable = outage
      let sessionsUnavailable = outage
      return installShellApi({
        runtime: {
          call: async ({ method }) => {
            if (method !== 'workspacePorts.scan') {
              throw new Error(`Unexpected status bar RPC: ${method}`)
            }
            return {
              id: 'storybook-port-scan',
              ok: true,
              result: portScan,
              _meta: { runtimeId: 'storybook' }
            }
          }
        },
        skills: {
          onUpdateRun: subscribe,
          getUpdateRun: async () => ({ state: 'idle' })
        },
        agentAwake: {
          onChanged: subscribe,
          getStatus: async () => ({ mode: 'off', active: false })
        },
        memory: {
          onResourceWindowVisibility: subscribe,
          resourceWindowVisible: async () => true,
          getSnapshot: async () => {
            if (snapshotUnavailable) {
              snapshotUnavailable = false
              throw new Error('Daemon is not responding')
            }
            return memory
          }
        },
        pty: {
          onSpawned: subscribe,
          onExit: subscribe,
          listSessions: async () => {
            if (sessionsUnavailable) {
              sessionsUnavailable = false
              throw new Error('Daemon is not responding')
            }
            return []
          }
        }
      })
    }
  )
  return ready ? (
    <div className="flex h-[26rem] flex-col justify-end bg-background text-foreground">
      <StatusBar floatingTerminalOpen={false} />
    </div>
  ) : null
}

const meta = { title: 'Shell/Status Bar' } satisfies Meta
export default meta
type Story = StoryObj<typeof meta>

export const StatusIndicators: Story = {
  render: () => <StatusFixture scenario="overview" />,
  async play({ canvas }) {
    await expect(await canvas.findByRole('button', { name: /Resource Manager/ })).toBeVisible()
    await expect(
      await canvas.findByRole('button', { name: 'Ports, 1 workspace port' })
    ).toBeVisible()
  }
}

export const UsageInStatusBar: Story = {
  render: () => <StatusFixture scenario="quota" />,
  async play({ canvas, canvasElement, userEvent }) {
    await userEvent.click(await canvas.findByRole('button', { name: 'Usage' }))
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(() => expect(within(body.getByRole('menu')).getByText('Claude')).toBeVisible())
  }
}

export const UsageNotConfigured: Story = {
  render: () => <StatusFixture scenario="empty-usage" />,
  async play({ canvas, canvasElement, userEvent }) {
    const cta = await canvas.findByRole('button', { name: 'Configure usage tracking' })
    await userEvent.hover(cta)
    const body = within(canvasElement.ownerDocument.body)
    const hide = () => body.getByRole('button', { name: 'Hide from status bar' })
    await waitFor(() => expect(hide()).toBeVisible())
    await userEvent.click(hide())
    await waitFor(() => expect(cta).not.toBeInTheDocument())
  }
}

export const VisibilityMenu: Story = {
  render: () => <StatusFixture scenario="ports" />,
  async play({ canvas, canvasElement }) {
    await expect(
      await canvas.findByRole('button', { name: 'Ports, 1 workspace port' })
    ).toBeVisible()
    const statusBar = canvasElement.querySelector('.status-bar-usage-cluster')
    if (!statusBar) {
      throw new Error('Expected the status bar surface')
    }
    await fireEvent.contextMenu(statusBar, {
      clientX: 36,
      clientY: statusBar.getBoundingClientRect().top
    })
    const menu = within(await within(canvasElement.ownerDocument.body).findByRole('menu'))
    const ports = menu.getByRole('menuitemcheckbox', { name: 'Ports' })
    await expect(ports).toBeChecked()
    await fireEvent.click(ports)
    await expect(canvas.queryByRole('button', { name: /Ports, / })).not.toBeInTheDocument()
  }
}

export const WorkspaceAndExternalPorts: Story = {
  render: () => <StatusFixture scenario="ports" />,
  async play({ canvas, canvasElement, userEvent }) {
    await userEvent.click(await canvas.findByRole('button', { name: 'Ports, 1 workspace port' }))
    const panel = within(await within(canvasElement.ownerDocument.body).findByRole('dialog'))
    await waitFor(async () => {
      await expect(panel.getByText('Dashboard')).toBeVisible()
      await expect(panel.getByText('vite')).toBeVisible()
    })
    const external = panel.getByRole('button', { name: 'External Ports 1' })
    await userEvent.click(external)
    await waitFor(() => expect(panel.getByText('postgres')).toBeVisible())
    await userEvent.click(external)
    await waitFor(() => expect(panel.queryByText('postgres')).not.toBeInTheDocument())
  }
}

export const NoPortsDetected: Story = {
  render: () => <StatusFixture scenario="empty-ports" />,
  async play({ canvas, canvasElement, userEvent }) {
    await userEvent.click(await canvas.findByRole('button', { name: 'Ports, 0 workspace ports' }))
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(() => expect(body.getByText('No workspace ports detected')).toBeVisible())
  }
}

export const PortScanInProgress: Story = {
  render: () => <StatusFixture scenario="scanning" />,
  async play({ canvas, canvasElement, userEvent }) {
    await userEvent.click(await canvas.findByRole('button', { name: 'Ports, 0 workspace ports' }))
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(() => expect(body.getByText('Scanning for workspace ports...')).toBeVisible())
  }
}

export const PortScanPermissionDenied: Story = {
  render: () => <StatusFixture scenario="scan-unavailable" />,
  async play({ canvas, canvasElement, userEvent }) {
    await userEvent.click(await canvas.findByRole('button', { name: 'Ports, 0 workspace ports' }))
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(() =>
      expect(
        body.getByText('Port scan unavailable on Local Linux: Permission denied')
      ).toBeVisible()
    )
  }
}

export const ResourceManager: Story = {
  render: () => <StatusFixture scenario="resource" />,
  async play({ canvas, canvasElement, userEvent }) {
    await userEvent.click(await canvas.findByRole('button', { name: /Resource Manager/ }))
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(() => expect(body.getByText('Nothing running right now')).toBeVisible())
  }
}

export const ResourceDaemonUnavailable: Story = {
  render: () => <StatusFixture scenario="daemon-outage" />,
  async play({ canvas, canvasElement, userEvent }) {
    await userEvent.click(await canvas.findByRole('button', { name: /Resource Manager/ }))
    const body = within(canvasElement.ownerDocument.body)
    await waitFor(() => expect(body.getByText('Daemon is not responding')).toBeVisible())
    await userEvent.click(body.getByRole('button', { name: 'Refresh' }))
    await waitFor(() => expect(body.getByText('Nothing running right now')).toBeVisible())
  }
}
