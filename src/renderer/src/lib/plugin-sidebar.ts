import { useEffect, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { create } from 'zustand'
import { useAppStore } from '@/store'
import { usePluginPanelsStore } from '@/store/plugin-panels'
import type { PluginHostListEntry } from '../../../preload/api-types'
import { composeWorktreeHostIdentity } from '../../../shared/worktree/host-qualified-identity'
import { openPluginPanelFromHost } from './ensure-plugin-tab'
import {
  sidebarBindings,
  sidebarSection,
  type PluginSidebarItem,
  type SidebarSection
} from './plugin-sidebar-routes'

export type { PluginSidebarItem } from './plugin-sidebar-routes'
export type PluginSidebarSection = Pick<SidebarSection, 'key' | 'pluginName' | 'items'> & {
  title: string
  icon: SidebarSection['slot']['icon']
}

const useCatalog = create<{ plugins?: PluginHostListEntry[]; sections: SidebarSection[] }>(() => ({
  sections: []
}))
let pending: { plugins: PluginHostListEntry[]; result: Promise<void> } | undefined

function providers(plugin: PluginHostListEntry) {
  if (
    !plugin.generation ||
    plugin.needsReconsent ||
    !plugin.projectScopes?.length ||
    !['running', 'idle'].includes(plugin.status) ||
    !plugin.capabilities.some((cap) => cap.kind === 'sidebar:contribute')
  ) {
    return []
  }
  return (
    plugin.slots?.filter((slot) => slot.sidebar && slot.panel && slot.location === 'workspace') ??
    []
  )
}

export function refreshPluginSidebar(): Promise<void> {
  const { plugins } = usePluginPanelsStore.getState()
  if (pending?.plugins === plugins) {
    return pending.result
  }
  // The worker enumerates its own resources. It never receives the clicked row or current path.
  const requests = plugins.flatMap((plugin) =>
    providers(plugin).map(async (slot) => {
      if (!slot.sidebar) {
        return
      }
      try {
        const response = await window.api.plugins.invokeCommand({
          pluginKey: plugin.pluginKey,
          commandId: slot.sidebar.command,
          args: {}
        })
        return sidebarSection(plugin, slot, response)
      } catch (error) {
        console.warn('Plugin sidebar unavailable', plugin.pluginKey, error)
        return undefined
      }
    })
  )
  const result = Promise.all(requests)
    .then((responses) => {
      if (plugins === usePluginPanelsStore.getState().plugins) {
        useCatalog.setState({
          plugins,
          sections: responses.filter((section) => section !== undefined)
        })
      }
    })
    .finally(() => {
      if (pending?.plugins === plugins) {
        pending = undefined
      }
    })
  pending = { plugins, result }
  return result
}

export function usePluginSidebarSections(): PluginSidebarSection[] {
  const { i18n } = useTranslation()
  const language = i18n.language?.split('-')[0]
  const plugins = usePluginPanelsStore((state) => state.plugins)
  const catalog = useCatalog()
  const enabled = catalog.plugins === plugins && catalog.sections.length > 0
  const folders = useAppStore((state) => (enabled ? state.folderWorkspaces : null))
  const groups = useAppStore((state) => (enabled ? state.projectGroups : null))
  const repos = useAppStore((state) => (enabled ? state.repos : null))
  const worktrees = useAppStore((state) => (enabled ? state.worktreesByRepo : null))
  useEffect(() => {
    if (!plugins.some((plugin) => providers(plugin).length)) {
      return
    }
    void refreshPluginSidebar()
    const timer = setInterval(refreshPluginSidebar, 30000)
    return () => clearInterval(timer)
  }, [plugins])
  return useMemo(() => {
    if (!folders || !groups || !repos || !worktrees) {
      return []
    }
    const bound = new Set(
      sidebarBindings(catalog.sections, {
        folderWorkspaces: folders,
        projectGroups: groups,
        repos,
        worktreesByRepo: worktrees
      }).values()
    )
    return catalog.sections.flatMap(({ key, pluginName, slot, items }) => {
      const visible = items.filter((item) => !bound.has(item))
      const title =
        Object.entries(slot.translations ?? {}).find(([lang]) => lang === language)?.[1] ??
        slot.title
      return visible.length ? [{ key, pluginName, title, icon: slot.icon, items: visible }] : []
    })
  }, [catalog, folders, groups, repos, worktrees, language])
}

export function openSidebarItem(item: PluginSidebarItem): void {
  const catalog = useCatalog.getState()
  if (
    catalog.plugins !== usePluginPanelsStore.getState().plugins ||
    !catalog.sections.some((section) => section.items.includes(item)) ||
    !useAppStore.getState().activeWorktreeId
  ) {
    return
  }
  openPluginPanelFromHost(item.pluginKey, item.panelId, {
    slotId: item.slotId,
    projectKey: item.projectKey,
    resourceId: item.resourceId
  })
}

export function openWorkspacePluginPanel(worktreeId: string): void {
  const catalog = useCatalog.getState()
  if (!catalog.sections.length || catalog.plugins !== usePluginPanelsStore.getState().plugins) {
    return
  }
  const state = useAppStore.getState()
  if (state.activeWorktreeId !== worktreeId || state.activeView !== 'terminal') {
    return
  }
  const identity = composeWorktreeHostIdentity(
    state.activeWorkspaceExecutionHostId ?? 'local',
    worktreeId
  )
  const item = sidebarBindings(catalog.sections, state).get(identity)
  if (item) {
    openSidebarItem(item)
  }
}
