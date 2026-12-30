import { useEffect, useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import {
  PluginSettingsSlots,
  ProjectPluginSlots,
  WorkspacePluginSlots
} from '@/components/plugin-tab/PluginNativeSlots'
import { PluginSidebarSections } from '@/components/sidebar/PluginSidebarSections'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { attachPanelNavigation } from '@/lib/plugin-panel-navigation'
import { useAppStore } from '@/store'
import { usePluginPanelsStore } from '@/store/plugin-panels'
import manifest from '../../../plugins/project-resources/quirky-plugin.json'
import type { PluginHostListEntry } from '../../../src/preload/api-types'
import { nativeSlot } from '../../../src/shared/plugins/plugin-manifest-fields'
import type { Repo } from '../../../src/shared/repo-types'
import { folderKey, projectKey, repoId } from './ProjectResources-data'
import { panelTitle, renderProjectResources, type ResourceArgs } from './ProjectResources-views'

const pluginKey = 'quirky.project-resources'
const generation = 'storybook-resources-generation'
const tabKey = 'plugin:quirky.project-resources/resources'
const repo: Repo = {
  id: repoId,
  path: '/fixture/observatory',
  displayName: 'Observatory',
  badgeColor: '#517c9d',
  addedAt: 0
}
const plugin: PluginHostListEntry = {
  pluginKey,
  generation,
  consentFingerprint: null,
  name: manifest.name,
  version: manifest.version,
  publisher: manifest.publisher,
  status: 'running',
  needsReconsent: false,
  pluginApi: 2,
  isDev: false,
  projectScopes: [folderKey],
  official: true,
  bundled: true,
  slots: manifest.contributes.slots.map((slot) => nativeSlot.parse(slot)),
  capabilities: [{ kind: 'sidebar:contribute', description: 'List project homes in the sidebar' }],
  panels: [{ id: 'resources', title: panelTitle, location: 'main', tabKey }],
  hasWorker: true,
  commands: [],
  restarts: 0
}

type HostArgs = { surface: 'sidebar' | 'workspace' | 'project' | 'settings' }
function ResourceHost({
  surface,
  id,
  globals
}: HostArgs & { id: string; globals: Record<string, unknown> }) {
  const [target, setTarget] = useState<ResourceArgs>()
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const previousApi = Object.getOwnPropertyDescriptor(window, 'api')
    const previousPlugins = usePluginPanelsStore.getState().plugins
    const { activeWorktreeId, activeView, activePluginPage, repos } = useAppStore.getState()
    const invokeCommand: Window['api']['plugins']['invokeCommand'] = async (request) => {
      if (request.pluginKey !== pluginKey) {
        throw new Error('Unexpected plugin command')
      }
      if (request.commandId === 'home.sidebar') {
        return {
          sidebarItems: [
            {
              projectKey: folderKey,
              resourceId: 'home',
              title: 'Observatory',
              description: 'Check the staging release notes'
            }
          ]
        }
      }
      if (
        request.commandId === 'slot.open' &&
        plugin.slots?.some(
          (slot) => JSON.stringify(request.args) === JSON.stringify({ slot: slot.id })
        )
      ) {
        return { panelId: 'resources' }
      }
      throw new Error(`Unavailable Project Resources host command: ${request.commandId}`)
    }
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { ...window.api, plugins: { ...window.api?.plugins, invokeCommand } }
    })
    useAppStore.setState({
      activeWorktreeId: null,
      activeView: 'terminal',
      activePluginPage: undefined
    })
    if (surface === 'project') {
      useAppStore.setState({ repos: [repo] })
    }
    usePluginPanelsStore.setState({
      plugins: [surface === 'project' ? { ...plugin, projectScopes: [projectKey] } : plugin]
    })
    const detach = attachPanelNavigation({ tabId: `page:${tabKey}`, generation }, (command) => {
      if (typeof command !== 'string' && 'slotId' in command) {
        setTarget({
          screen: ['project-home', 'project-home-menu'].includes(command.slotId)
            ? 'Project home'
            : 'Library',
          slotId: command.slotId
        })
      }
    })
    setReady(true)
    return () => {
      detach()
      usePluginPanelsStore.setState({ plugins: previousPlugins })
      useAppStore.setState({
        activeWorktreeId,
        activeView,
        activePluginPage,
        ...(surface === 'project' ? { repos } : {})
      })
      if (previousApi) {
        Object.defineProperty(window, 'api', previousApi)
      } else {
        Reflect.deleteProperty(window, 'api')
      }
    }
  }, [surface])

  if (!ready) {
    return null
  }

  return (
    <div className="flex min-h-screen">
      <div className="min-h-screen w-72 shrink-0 border-r border-border bg-worktree-sidebar pt-2">
        {surface === 'sidebar' ? <PluginSidebarSections /> : null}
        {surface === 'workspace' || surface === 'project' ? (
          <DropdownMenu>
            <DropdownMenuTrigger>
              {surface === 'workspace' ? 'Workspace actions' : 'Project actions'}
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              {surface === 'workspace' ? (
                <WorkspacePluginSlots workspace={folderKey} host="local" disabled={false} />
              ) : (
                <ProjectPluginSlots repo={repo} />
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
        {surface === 'settings' ? <PluginSettingsSlots plugin={plugin} /> : null}
      </div>
      {target ? (
        <div className="min-w-0 flex-1">
          {renderProjectResources(target, {
            id,
            globals: { ...globals, workspace: surface === 'project' ? 'worktree' : 'folder' }
          })}
        </div>
      ) : null}
    </div>
  )
}

const meta: Meta<HostArgs> = {
  title: 'Plugins/Project Resources/Host contributions',
  tags: ['bundled'],
  parameters: {
    docs: {
      description: {
        component:
          'Bundled plugin. The desktop renders these native contributions from the Project Resources manifest. Navigation opens the same sandboxed panel used in the standalone previews.'
      }
    }
  },
  render: ({ surface }, { id, globals }) => (
    <ResourceHost key={`${id}:${surface}`} surface={surface} id={id} globals={globals} />
  )
}
export default meta
type Story = StoryObj<HostArgs>

export const Sidebar: Story = {
  args: { surface: 'sidebar' },
  async play({ canvas, userEvent }) {
    const home = await canvas.findByRole('button', { name: 'Observatory' })
    await expect(home).toHaveAccessibleDescription('Check the staging release notes')
    const section = canvas.getByRole('button', { name: 'Project home Project Resources' })
    section.focus()
    await userEvent.keyboard('{Enter}')
    await waitFor(() => expect(home).not.toBeVisible())
    await userEvent.keyboard('{Enter}')
    const restoredHome = await canvas.findByRole('button', { name: 'Observatory' })
    await userEvent.click(restoredHome)
    await expect(await canvas.findByTitle(panelTitle)).toBeVisible()
  }
}

export const WorkspaceSlots: Story = {
  args: { surface: 'workspace' },
  async play({ canvas, canvasElement, userEvent }) {
    await userEvent.click(await canvas.findByRole('button', { name: 'Workspace actions' }))
    const page = within(canvasElement.ownerDocument.body)
    await waitFor(() => expect(page.getByRole('menuitem', { name: panelTitle })).toBeVisible())
    await userEvent.click(page.getByRole('menuitem', { name: 'Project home' }))
    await waitFor(() => expect(page.queryByRole('menu', { hidden: true })).not.toBeInTheDocument())
    await expect(await canvas.findByTitle(panelTitle)).toBeVisible()
  }
}

export const ProjectMenuSlot: Story = {
  args: { surface: 'project' },
  async play({ canvas, canvasElement, userEvent }) {
    await userEvent.click(await canvas.findByRole('button', { name: 'Project actions' }))
    const page = within(canvasElement.ownerDocument.body)
    await waitFor(() => expect(page.getByRole('menuitem', { name: 'Project home' })).toBeVisible())
    await userEvent.click(page.getByRole('menuitem', { name: 'Project home' }))
    await waitFor(() => expect(page.queryByRole('menu', { hidden: true })).not.toBeInTheDocument())
    await expect(await canvas.findByTitle(panelTitle)).toBeVisible()
  }
}

export const SettingsSlot: Story = {
  args: { surface: 'settings' },
  async play({ canvas, userEvent }) {
    await userEvent.click(await canvas.findByRole('button', { name: panelTitle }))
    await expect(await canvas.findByTitle(panelTitle)).toBeVisible()
  }
}
