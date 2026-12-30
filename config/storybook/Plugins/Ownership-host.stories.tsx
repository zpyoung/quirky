import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect } from 'storybook/test'
import { PluginSettingsSlots } from '@/components/plugin-tab/PluginNativeSlots'
import { useAppStore } from '@/store'
import { usePluginPanelsStore } from '@/store/plugin-panels'
import manifest from '../../../plugins/ownership/quirky-plugin.json'
import type { PluginHostListEntry } from '../../../src/preload/api-types'
import { nativeSlot } from '../../../src/shared/plugins/plugin-manifest-fields'
import { pluginPanelTabKey } from '../../../src/shared/plugins/plugin-tab-key'
import type { Tab } from '../../../src/shared/tab-types'
import { useSetupSession } from '../Setup/setup-data'
import { ownershipProjects } from './Ownership-data'
import { ownershipDocs, OwnershipPanelPreview } from './Ownership-views'

const pluginKey = 'quirky.ownership'
const panelId = 'ownership'
const tabKey = pluginPanelTabKey(pluginKey, panelId)
const slotId = 'settings-ownership'
const worktreeId = 'atlas::/Users/story/Atlas'
const groupId = 'ownership-story-group'
const tabId = 'ownership-story-tab'
const slot = manifest.contributes.slots.find(({ id }) => id === slotId)
const plugin: PluginHostListEntry = {
  pluginKey,
  name: manifest.name,
  version: manifest.version,
  description: manifest.description,
  publisher: manifest.publisher,
  consentFingerprint: 'ownership-story-consent',
  status: 'idle',
  needsReconsent: false,
  generation: 'ownership-story-generation',
  isDev: false,
  official: true,
  bundled: false,
  pluginApi: 2,
  capabilities: manifest.capabilities.map(({ kind }) => ({ kind, description: kind })),
  panels: [{ id: panelId, tabKey, title: manifest.name, location: 'main', icon: 'layers' }],
  projectScopes: Object.values(ownershipProjects),
  slots: slot && [nativeSlot.parse(slot)],
  commands: [],
  hasWorker: true,
  restarts: 0
}

const existingTab: Tab = {
  id: tabId,
  entityId: tabKey,
  groupId,
  worktreeId,
  contentType: 'plugin',
  label: manifest.name,
  customLabel: null,
  color: null,
  sortOrder: 0,
  createdAt: 1
}

function OwnershipSettings({ globals }: { globals: Record<string, unknown> }) {
  const ready = useSetupSession(() => ({
    prepare: () => {
      const { plugins } = usePluginPanelsStore.getState()
      usePluginPanelsStore.setState({ plugins: [plugin] })
      return () => usePluginPanelsStore.setState({ plugins })
    },
    api: {
      plugins: {
        async invokeCommand(request) {
          const { args } = request
          if (
            request.pluginKey !== pluginKey ||
            request.commandId !== 'open' ||
            !args ||
            typeof args !== 'object' ||
            !('slot' in args) ||
            args.slot !== slotId
          ) {
            throw new Error('Unexpected Ownership settings command')
          }
          return { panelId }
        }
      }
    },
    store: {
      activeView: 'settings',
      activeWorktreeId: worktreeId,
      activeTabId: null,
      activeTabIdByWorktree: {},
      activeTabType: 'terminal',
      activeTabTypeByWorktree: {},
      activeFileId: null,
      activeFileIdByWorktree: {},
      activeBrowserTabId: null,
      activeBrowserTabIdByWorktree: {},
      unifiedTabsByWorktree: { [worktreeId]: [{ ...existingTab }] },
      groupsByWorktree: {
        [worktreeId]: [{ id: groupId, worktreeId, activeTabId: null, tabOrder: [tabId] }]
      },
      activeGroupIdByWorktree: { [worktreeId]: groupId }
    }
  }))
  const isVisible = useAppStore(
    (state) => state.activeView === 'terminal' && state.getActiveTab(worktreeId)?.id === tabId
  )

  if (!ready) {
    return null
  }
  if (isVisible) {
    return <OwnershipPanelPreview screen="overview" id="ownership-settings" globals={globals} />
  }
  return (
    <div className="min-h-screen bg-background p-6 text-foreground">
      <PluginSettingsSlots plugin={plugin} />
    </div>
  )
}

const meta = {
  title: 'Plugins/Ownership/Host',
  tags: ['optional-plugin'],
  parameters: {
    layout: 'fullscreen',
    docs: {
      description: {
        component: `${ownershipDocs} The Settings contribution focuses its existing tab in the current workspace.`
      }
    }
  },
  render: (_, { globals }) => <OwnershipSettings globals={globals} />
} satisfies Meta

export default meta
type Story = StoryObj<typeof meta>

export const Settings: Story = {
  play: async ({ canvas, userEvent }) => {
    const open = await canvas.findByRole('button', { name: 'Ownership' })
    await expect(open).toBeVisible()
    open.focus()
    await userEvent.keyboard('{Enter}')
    await expect(canvas.findByTitle('Ownership')).resolves.toBeVisible()
  }
}
