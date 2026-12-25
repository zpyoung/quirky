// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ReactI18nextModule from 'react-i18next'
import type { PluginHostListEntry } from '../../../../preload/api-types'
import { useAppStore } from '@/store'
import { usePluginPanelsStore } from '@/store/plugin-panels'
import { localProjectKey } from '@/lib/plugin-project-menu'
import { attachPanelNavigation } from '@/lib/plugin-panel-navigation'
import { makeTabGroup, makeWorktree, TEST_REPO } from '@/store/slices/store-test-helpers'
import { makeFolderWorkspace } from '@/store/slices/worktrees-slice-test-fixtures'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '../ui/dropdown-menu'
import { PluginSettingsSlots, WorkspacePluginSlots } from './PluginNativeSlots'

const { error } = vi.hoisted(() => ({ error: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error } }))
vi.mock('@/runtime/layout-apply-send', () => ({ recordLayoutApply: vi.fn() }))
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof ReactI18nextModule>()),
  useTranslation: () => ({ i18n: { language: 'en' } })
}))

const workspace = 'repo1::/repo1'
const panelKey = 'plugin:quirky.workstreams/workstreams'
const invokeCommand = vi.fn<Window['api']['plugins']['invokeCommand']>()
let container: HTMLDivElement
let root: Root
let originalApi: Window['api']
let plugin: PluginHostListEntry

function selectedPanel() {
  const state = useAppStore.getState()
  return state.activeView === 'terminal' && state.activeWorktreeId
    ? state.getActiveTab(state.activeWorktreeId)
    : null
}

async function clickWorkstreams() {
  const button = Array.from(
    document.body.querySelectorAll<HTMLElement>('button, [role="menuitem"]')
  ).find((element) => element.textContent?.trim() === 'Workstreams')
  if (!button) {
    throw new Error('Workstreams entry missing')
  }
  await act(async () => button.click())
}

beforeEach(() => {
  originalApi = window.api
  window.api = {
    ...window.api,
    plugins: { ...window.api?.plugins, invokeCommand }
  }
  invokeCommand.mockReset().mockResolvedValue({ panelId: 'workstreams' })
  error.mockClear()
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({
    activeView: 'plugins',
    activeWorktreeId: workspace,
    activeWorkspaceKey: `worktree:${workspace}`,
    activeWorkspaceExecutionHostId: 'local',
    repos: [TEST_REPO],
    worktreesByRepo: { repo1: [makeWorktree({ id: workspace, repoId: 'repo1' })] },
    groupsByWorktree: {
      [workspace]: [makeTabGroup({ id: 'main', worktreeId: workspace })]
    },
    activeGroupIdByWorktree: { [workspace]: 'main' }
  })
  const projectKey = localProjectKey(TEST_REPO)
  if (!projectKey) {
    throw new Error('Local project key missing')
  }
  plugin = {
    pluginKey: 'quirky.workstreams',
    consentFingerprint: 'approved',
    name: 'Workstreams',
    publisher: 'quirky',
    version: '1.0.0',
    status: 'running',
    generation: 'g1',
    needsReconsent: false,
    isDev: false,
    official: true,
    bundled: true,
    hasWorker: true,
    restarts: 0,
    capabilities: [],
    commands: [],
    projectScopes: [projectKey, 'folder:folder-1'],
    panels: [{ id: 'workstreams', title: 'Workstreams', location: 'main', tabKey: panelKey }],
    slots: [
      {
        id: 'settings',
        location: 'settings',
        when: 'always',
        title: 'Workstreams',
        icon: 'layers',
        command: 'slot.open',
        panel: 'workstreams'
      },
      {
        id: 'workspace',
        location: 'workspace',
        when: 'workspace',
        title: 'Workstreams',
        icon: 'layers',
        command: 'slot.workspace',
        panel: 'workstreams'
      }
    ]
  }
  usePluginPanelsStore.getState().setPlugins([plugin])
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  window.api = originalApi
  usePluginPanelsStore.getState().setPlugins([])
  vi.restoreAllMocks()
})

describe('native plugin panel slots', () => {
  it('leaves Plugins for the selected panel and reuses it when opened again', async () => {
    await act(async () => root.render(<PluginSettingsSlots plugin={plugin} />))
    await clickWorkstreams()

    const first = selectedPanel()
    expect(first).toMatchObject({ contentType: 'plugin', entityId: panelKey, groupId: 'main' })
    expect(error).not.toHaveBeenCalled()
    useAppStore.getState().setActiveView('plugins')
    await clickWorkstreams()
    expect(selectedPanel()?.id).toBe(first?.id)
    expect(useAppStore.getState().unifiedTabsByWorktree[workspace]).toHaveLength(1)
  })

  it.each(['worktree', 'folder'])(
    'opens from a %s workspace menu with its approved scope',
    async (kind) => {
      const key = kind === 'folder' ? 'folder:folder-1' : `worktree:${workspace}`
      if (kind === 'folder') {
        useAppStore.setState({ activeWorktreeId: key, folderWorkspaces: [makeFolderWorkspace()] })
      }
      useAppStore.getState().setActiveView('terminal')
      await act(async () =>
        root.render(
          <DropdownMenu defaultOpen modal={false}>
            <DropdownMenuTrigger>Workspace menu</DropdownMenuTrigger>
            <DropdownMenuContent>
              <WorkspacePluginSlots workspace={key} host="local" disabled={false} />
            </DropdownMenuContent>
          </DropdownMenu>
        )
      )
      await clickWorkstreams()
      const tab = selectedPanel()
      expect(tab).toMatchObject({ contentType: 'plugin', entityId: panelKey })
      if (!tab) {
        throw new Error('Panel tab missing')
      }
      const navigate = vi.fn()
      const detach = attachPanelNavigation({ tabId: tab.id, generation: 'g1' }, navigate)
      expect(navigate).toHaveBeenCalledWith({
        slotId: 'workspace',
        projectKey: kind === 'folder' ? key : localProjectKey(TEST_REPO),
        groupId: undefined,
        workspaceKey: key
      })
      detach()
    }
  )

  it.each(['rejected', 'unexpected panel', 'stale generation'])(
    'keeps Plugins visible after %s',
    async (failure) => {
      invokeCommand.mockImplementation(async () => {
        if (failure === 'rejected') {
          throw new Error('Worker unavailable')
        }
        if (failure === 'stale generation') {
          usePluginPanelsStore.getState().setPlugins([{ ...plugin, generation: 'g2' }])
        }
        return { panelId: failure === 'unexpected panel' ? 'other' : 'workstreams' }
      })
      await act(async () => root.render(<PluginSettingsSlots plugin={plugin} />))
      await clickWorkstreams()
      expect(useAppStore.getState().activeView).toBe('plugins')
      expect(useAppStore.getState().unifiedTabsByWorktree[workspace] ?? []).toHaveLength(0)
    }
  )
})
