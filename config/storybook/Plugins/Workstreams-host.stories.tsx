import { useLayoutEffect, useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import type { PluginHostListEntry } from '../../../src/preload/api-types'
import { pluginManifestSchema } from '../../../src/shared/plugins/plugin-manifest'
import { pluginPanelTabKey } from '../../../src/shared/plugins/plugin-tab-key'
import manifest from '../../../plugins/workstreams/quirky-plugin.json'
import {
  PluginSettingsSlots,
  WorkspacePluginSlots
} from '@/components/plugin-tab/PluginNativeSlots'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { attachPanelNavigation, type PanelSlotTarget } from '@/lib/plugin-panel-navigation'
import { pluginPageTabId } from '@/lib/ensure-plugin-tab'
import { useAppStore } from '@/store'
import { usePluginPanelsStore } from '@/store/plugin-panels'
import { PluginStoryHost } from '../Settings/plugin-data'
import { storyEnvironment } from '../environment'
import { projectKey } from './Workstreams-data'
import { renderWorkstreams, workstreamsTitle } from './Workstreams-views'

const pluginKey = 'quirky.workstreams'
const panelId = 'workstreams'
const tabKey = pluginPanelTabKey(pluginKey, panelId)
const generation = 'storybook-workstreams'
const slots = pluginManifestSchema.parse({ ...manifest, engines: { quirky: '>=1.0.0' } })
  .contributes?.slots
const plugin: PluginHostListEntry = {
  pluginKey,
  name: manifest.name,
  version: manifest.version,
  publisher: manifest.publisher,
  status: 'running',
  generation,
  needsReconsent: false,
  consentFingerprint: null,
  pluginApi: 2,
  isDev: false,
  official: true,
  bundled: true,
  hasWorker: true,
  restarts: 0,
  capabilities: [],
  commands: [],
  slots,
  projectScopes: [projectKey],
  panels: [{ id: panelId, title: workstreamsTitle, location: 'main', tabKey }]
}

type Args = { location: 'workspace' | 'settings'; disabled?: boolean; granted?: boolean }

function HostContribution({
  location,
  disabled = false,
  granted = true,
  id,
  globals
}: Args & {
  id: string
  globals: Record<string, unknown>
}) {
  const [entry] = useState(() => (granted ? plugin : { ...plugin, projectScopes: [] }))
  const [ready, setReady] = useState(false)
  const [target, setTarget] = useState<PanelSlotTarget>()
  const environment = storyEnvironment(globals)
  const activePluginPage = useAppStore((state) => state.activePluginPage)

  useLayoutEffect(() => {
    const { activeView, activePluginPage, activeWorktreeId } = useAppStore.getState()
    const { plugins } = usePluginPanelsStore.getState()
    usePluginPanelsStore.setState({ plugins: [entry] })
    useAppStore.setState({
      activeWorktreeId: null,
      activePluginPage: undefined,
      activeView: 'terminal'
    })
    const detach = attachPanelNavigation(
      { tabId: pluginPageTabId(tabKey), generation },
      (command) => {
        if (typeof command !== 'string' && 'slotId' in command) {
          setTarget(command)
        }
      }
    )
    setReady(true)
    return () => {
      detach()
      useAppStore.setState({ activeView, activePluginPage, activeWorktreeId })
      usePluginPanelsStore.setState({ plugins })
    }
  }, [entry])

  if (!ready) {
    return null
  }
  return (
    <PluginStoryHost
      createMethods={() => ({
        invokeCommand: async ({ pluginKey: requested, commandId }) => {
          const expected = location === 'workspace' ? 'slot.workspace' : 'slot.open'
          if (requested !== pluginKey || commandId !== expected) {
            throw new Error('Preview slot unavailable.')
          }
          return { panelId }
        }
      })}
    >
      <div className="space-y-3 p-4">
        {location === 'settings' ? (
          <PluginSettingsSlots plugin={entry} />
        ) : (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline">Workspace actions</Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <WorkspacePluginSlots
                workspace={projectKey}
                host={environment.connection === 'remote' ? 'storybook-remote' : 'local'}
                disabled={disabled}
              />
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {activePluginPage === tabKey &&
          target &&
          renderWorkstreams({ scenario: 'active', target }, { id, globals })}
      </div>
    </PluginStoryHost>
  )
}

const meta = {
  title: 'Plugins/Workstreams Host',
  tags: ['bundled'],
  parameters: {
    docs: {
      description: {
        component:
          'Bundled Workstreams workspace and settings contributions registered by the plugin manifest.'
      }
    }
  },
  render: (args, { id, globals }) => (
    <HostContribution key={JSON.stringify([id, args])} {...args} id={id} globals={globals} />
  )
} satisfies Meta<Args>

export default meta
type Story = StoryObj<Args>

export const WorkspaceSlot: Story = {
  args: { location: 'workspace' },
  play: async ({ canvas, canvasElement, userEvent, globals }) => {
    const menuTrigger = await canvas.findByRole('button', { name: 'Workspace actions' })
    menuTrigger.focus()
    await userEvent.keyboard('{ArrowDown}')
    const body = within(canvasElement.ownerDocument.body)
    const menu = await body.findByRole('menu')
    if (storyEnvironment(globals).connection === 'remote') {
      await expect(
        within(menu).queryByRole('menuitem', { name: workstreamsTitle })
      ).not.toBeInTheDocument()
      await userEvent.keyboard('{Escape}')
      await waitFor(() => expect(menu).not.toBeInTheDocument())
      return
    }
    const getSlot = () => body.getByRole('menuitem', { name: workstreamsTitle })
    await waitFor(() => expect(getSlot()).toBeVisible())
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(menu).not.toBeInTheDocument())
    await waitFor(() => expect(menuTrigger).toHaveFocus())
    await userEvent.click(menuTrigger)
    const reopenedMenu = await body.findByRole('menu')
    await waitFor(() => expect(getSlot()).toBeVisible())
    await userEvent.click(getSlot())
    await waitFor(() => expect(reopenedMenu).not.toBeInTheDocument())
    await expect(await canvas.findByTitle(workstreamsTitle)).toBeVisible()
  }
}

export const WorkspaceSlotDisabled: Story = {
  args: { location: 'workspace', disabled: true },
  play: async ({ canvas, canvasElement, userEvent, globals }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Workspace actions' }))
    const menu = await within(canvasElement.ownerDocument.body).findByRole('menu')
    if (storyEnvironment(globals).connection !== 'remote') {
      await expect(within(menu).getByRole('menuitem', { name: workstreamsTitle })).toHaveAttribute(
        'aria-disabled',
        'true'
      )
    }
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(menu).not.toBeInTheDocument())
  }
}

export const WorkspaceWithoutGrant: Story = {
  args: { location: 'workspace', granted: false },
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Workspace actions' }))
    const menu = await within(canvasElement.ownerDocument.body).findByRole('menu')
    await expect(
      within(menu).queryByRole('menuitem', { name: workstreamsTitle })
    ).not.toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(menu).not.toBeInTheDocument())
  }
}

export const SettingsSlot: Story = {
  args: { location: 'settings' },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: workstreamsTitle }))
    await expect(await canvas.findByTitle(workstreamsTitle)).toBeVisible()
  }
}
