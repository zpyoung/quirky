import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { PluginHostListEntry } from '../../../../preload/api-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host'
import { parseWorkspaceKey } from '../../../../shared/workspace-scope'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import { localProjectKey } from '@/lib/plugin-project-menu'
import { useAppStore } from '@/store'
import type { ActivePluginPanel } from '@/store/plugin-panels'

type Badges = Record<
  string,
  {
    badgeCount: number
    badgeLabel: string
    open?: {
      generation: string
      pluginKey: string
      panelId: string
      slotId: string
      projectKey: string
    }
  }
>

export function usePluginPanelBadges(
  panels: ActivePluginPanel[],
  installed: PluginHostListEntry[]
) {
  const { i18n } = useTranslation()
  const language = i18n.language?.split('-')[0]
  const hasBadges = panels.some((panel) => panel.badge)
  const projectKey = useAppStore((state) => {
    if (!hasBadges) {
      return
    }
    const host = state.activeWorkspaceExecutionHostId
    if (host && host !== LOCAL_EXECUTION_HOST_ID) {
      return
    }
    const workspace = parseWorkspaceKey(state.activeWorkspaceKey ?? '')
    if (workspace?.type === 'folder') {
      const folder = state.folderWorkspaces.find((f) => f.id === workspace.folderWorkspaceId)
      return folder &&
        (!folder.executionHostId || folder.executionHostId === LOCAL_EXECUTION_HOST_ID)
        ? `folder:${folder.id}`
        : undefined
    }
    const id = workspace?.worktreeId ?? state.activeWorktreeId
    if (!id) {
      return
    }
    const repoId = getRepoIdFromWorktreeId(id)
    const repo = state.repos.find((r) => r.id === repoId)
    return repo ? localProjectKey(repo) : undefined
  })
  const requests = useMemo(
    () =>
      panels.flatMap(({ pluginKey, id, tabKey, badge }) => {
        if (!badge || !projectKey) {
          return []
        }
        const plugin = installed.find((p) => p.pluginKey === pluginKey)
        if (
          !plugin?.generation ||
          plugin.needsReconsent ||
          !['idle', 'running'].includes(plugin.status) ||
          !plugin.projectScopes?.includes(projectKey)
        ) {
          return []
        }
        const label =
          Object.entries(badge.translations ?? {}).find(([lang]) => lang === language)?.[1] ??
          badge.label
        const open = badge.slot
          ? {
              generation: plugin.generation,
              pluginKey,
              panelId: id,
              slotId: badge.slot,
              projectKey
            }
          : undefined
        return [{ pluginKey, tabKey, label, commandId: badge.command, projectKey, open }]
      }),
    [panels, projectKey, installed, language]
  )
  // A list refresh, including a generation change, immediately invalidates the old result.
  const [result, setResult] = useState<{ requests: typeof requests; badges: Badges }>()
  useEffect(() => {
    if (!requests.length) {
      return
    }
    let disposed = false
    let timer: ReturnType<typeof setTimeout>
    async function refresh() {
      const badges: Badges = {}
      await Promise.all(
        requests.map(async ({ pluginKey, commandId, projectKey: key, tabKey, label, open }) => {
          try {
            const count = await window.api.plugins.invokeCommand({
              pluginKey,
              commandId,
              args: { projectKey: key }
            })
            if (typeof count === 'number' && Number.isSafeInteger(count) && count > 0) {
              badges[tabKey] = {
                open,
                badgeCount: count,
                badgeLabel: label.replaceAll('{count}', String(count))
              }
            }
          } catch {
            // An unavailable worker must never block navigation.
          }
        })
      )
      if (!disposed) {
        setResult({ requests, badges })
        timer = setTimeout(() => void refresh(), 30000)
      }
    }
    void refresh()
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  }, [requests])
  return result?.requests === requests ? result.badges : undefined
}
