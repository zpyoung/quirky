import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor } from 'storybook/test'
import { toast, Toaster } from 'sonner'
import { PluginSettingsSlots } from '@/components/plugin-tab/PluginNativeSlots'
import { useAppStore } from '@/store'
import { usePluginPanelsStore } from '@/store/plugin-panels'
import manifest from '../../../plugins/evaluations/quirky-plugin.json'
import type { PluginHostListEntry } from '../../../src/preload/api-types'
import { nativeSlot } from '../../../src/shared/plugins/plugin-manifest-fields'
import { pluginPanelTabKey } from '../../../src/shared/plugins/plugin-tab-key'
import type { Tab } from '../../../src/shared/tab-types'
import { storyEnvironment } from '../environment'
import { useSetupSession } from '../Setup/setup-data'
import { renderEvaluations } from './Evaluations-views'

const pluginKey = `${manifest.publisher}.${manifest.id}`
const panelId = 'overview'
const tabKey = pluginPanelTabKey(pluginKey, panelId)
const worktreeId = 'evaluation-release-workshop::/Users/story/release-workshop'
const groupId = 'evaluation-group'
const panelTab: Tab = {
  id: 'evaluation-overview-tab',
  entityId: tabKey,
  label: manifest.name,
  contentType: 'plugin',
  groupId,
  worktreeId,
  color: null,
  customLabel: null,
  sortOrder: 0,
  createdAt: Date.UTC(2026, 11, 29)
}
const slot = nativeSlot.parse(manifest.contributes.slots[0])

function pluginEntry(mode: HostArgs['mode']): PluginHostListEntry {
  return {
    pluginKey,
    name: manifest.name,
    version: manifest.version,
    publisher: manifest.publisher,
    description: manifest.description,
    status: mode === 'disabled' ? 'disabled' : 'idle',
    needsReconsent: mode === 'review',
    consentFingerprint: 'evaluation-permissions',
    isDev: false,
    official: true,
    bundled: false,
    pluginApi: 2,
    generation: 'evaluation-story',
    capabilities: manifest.capabilities.map(({ kind }) => ({ kind, description: kind })),
    slots: [slot],
    panels: [{ id: panelId, title: manifest.name, tabKey, location: 'main', icon: 'layers' }],
    commands: [
      {
        id: 'open',
        title: 'Open Evaluations',
        context: 'global',
        handler: { type: 'worker' },
        keybindings: []
      }
    ],
    hasWorker: true,
    restarts: 0
  }
}

type HostArgs = { mode: 'enabled' | 'retry' | 'disabled' | 'review' }

function SettingsEntry({
  mode,
  id,
  globals
}: HostArgs & { id: string; globals: Record<string, unknown> }) {
  const plugin = pluginEntry(mode)
  const ready = useSetupSession(() => {
    let failFirstCall = mode === 'retry'
    return {
      prepare: () => {
        const { plugins } = usePluginPanelsStore.getState()
        usePluginPanelsStore.setState({ plugins: [plugin] })
        return () => {
          usePluginPanelsStore.setState({ plugins })
          if (mode === 'retry') {
            toast.dismiss()
          }
        }
      },
      api: {
        plugins: {
          async invokeCommand({ pluginKey: requested, commandId, args }) {
            if (
              requested !== pluginKey ||
              commandId !== slot.command ||
              !args ||
              typeof args !== 'object' ||
              !('slot' in args) ||
              args.slot !== slot.id
            ) {
              throw new Error('Unexpected Evaluations settings action')
            }
            if (failFirstCall) {
              failFirstCall = false
              throw new Error('Evaluations did not open')
            }
            return { panelId }
          }
        }
      },
      store: {
        activeWorktreeId: worktreeId,
        activeView: 'settings',
        // Reopen a real existing workspace tab without asking the desktop layout owner to create one.
        unifiedTabsByWorktree: { [worktreeId]: [panelTab] },
        groupsByWorktree: {
          [worktreeId]: [{ id: groupId, worktreeId, activeTabId: null, tabOrder: [panelTab.id] }]
        },
        activeGroupIdByWorktree: { [worktreeId]: groupId },
        activeTabType: 'terminal',
        activeTabTypeByWorktree: {},
        activeTabId: null,
        activeTabIdByWorktree: {},
        activeBrowserTabId: null,
        activeBrowserTabIdByWorktree: {},
        activeFileId: null,
        activeFileIdByWorktree: {}
      }
    }
  })
  const opened = useAppStore(
    (state) =>
      state.activeView === 'terminal' && state.getActiveTab(worktreeId)?.entityId === tabKey
  )
  if (!ready) {
    return null
  }
  const environment = storyEnvironment(globals)
  return (
    <div className="min-h-screen bg-background text-foreground">
      {opened ? (
        renderEvaluations({ section: 'runs', scenario: 'ready' }, { id, globals })
      ) : (
        <div className="mx-auto max-w-3xl space-y-3 p-6">
          <h1 className="text-lg font-semibold">Plugin settings</h1>
          <PluginSettingsSlots plugin={plugin} />
        </div>
      )}
      {mode === 'retry' && <Toaster theme={environment.theme} />}
    </div>
  )
}

const meta = {
  title: 'Plugins/Evaluations/Host',
  tags: ['optional-plugin'],
  parameters: {
    layout: 'fullscreen',
    docs: {
      description: {
        component:
          'The optional Evaluations settings contribution. An enabled, approved plugin offers a shortcut back to its main panel.'
      }
    }
  },
  render: (args, { id, globals }) => (
    <SettingsEntry key={`${id}:${args.mode}`} {...args} id={id} globals={globals} />
  )
} satisfies Meta<HostArgs>

export default meta

type Story = StoryObj<HostArgs>

export const SettingsSlot: Story = {
  args: { mode: 'enabled' },
  async play({ canvas, userEvent }) {
    const shortcut = await canvas.findByRole('button', { name: 'Evaluations' })
    await expect(shortcut).toBeVisible()
    shortcut.focus()
    await userEvent.keyboard('{Enter}')
    await expect(await canvas.findByTitle('Evaluations')).toBeVisible()
  }
}

export const SettingsSlotRetry: Story = {
  args: { mode: 'retry' },
  async play({ canvas, userEvent }) {
    const shortcut = await canvas.findByRole('button', { name: 'Evaluations' })
    await userEvent.click(shortcut)
    await waitFor(async () => {
      await expect(canvas.getByText('Error')).toBeVisible()
    })
    await userEvent.click(shortcut)
    await expect(await canvas.findByTitle('Evaluations')).toBeVisible()
  }
}

export const SettingsSlotDisabled: Story = {
  args: { mode: 'disabled' },
  async play({ canvas }) {
    await expect(await canvas.findByRole('heading', { name: 'Plugin settings' })).toBeVisible()
    await expect(canvas.queryByRole('button', { name: 'Evaluations' })).not.toBeInTheDocument()
  }
}

export const SettingsSlotNeedsApproval: Story = {
  args: { mode: 'review' },
  async play({ canvas }) {
    await expect(await canvas.findByRole('heading', { name: 'Plugin settings' })).toBeVisible()
    await expect(canvas.queryByRole('button', { name: 'Evaluations' })).not.toBeInTheDocument()
  }
}
