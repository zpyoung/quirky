import { useCallback, useMemo } from 'react'
import { Plug, Files, GitBranch, ListChecks, MessagesSquare, Workflow } from 'lucide-react'
import { useAppStore } from '@/store'
import { useRepoById } from '@/store/selectors'
import { isFolderRepo } from '../../../../shared/repo-kind'
import { parseWorkspaceKey } from '../../../../shared/workspace-scope'
import { getVisibleRightSidebarActivityItems } from './right-sidebar-activity-visibility'
import { getPluginPanelActivityItems } from './plugin-panel-activity-items'
import {
  getPortsPanelOwnerKey,
  portsPanelHostForOwnerKey,
  portsPanelReachesRemoteHost
} from './ports-panel-host'
import {
  collectInstalledPluginTabKeys,
  usePluginPanels,
  usePluginPanelsStore,
  type PluginPanelsFetchStatus
} from '@/store/plugin-panels'
import { useShortcutLabel } from '@/hooks/useShortcutLabel'
import { translate } from '@/i18n/i18n'
import { ensurePluginTab, openPluginPanelFromHost } from '@/lib/ensure-plugin-tab'
import { usePluginPanelBadges } from './use-plugin-panel-badges'
import { AgentSessionHistoryIcon } from './agent-session-history-icon'
import { useSourceControlDirtyItemOverride } from './fork-dirty-branch-indicator/use-source-control-dirty-item-override'
import { getSessionInfoActivityItem } from './fork-session-info/session-info-activity-item'
import { useAvatarActivityItems } from '../avatar/avatar-activity-item'
import { useVisibleWorktreeDiffComments } from '../diff-comments/use-visible-worktree-diff-comments'
import { useBotsAvailable } from '../bots/use-bots-state'
import { useNeedsYouActivityItems } from '../needs-you/needs-you-activity-item'
import { canShowRightSidebarForView } from '@/lib/right-sidebar-visibility'
import type { ActivityBarItem } from './activity-bar-buttons'

export type RightSidebarActivityItems = {
  visibleItems: ActivityBarItem[]
  activeFolderWorkspaceKey: string | null
  pluginSystemEnabled: boolean
  pluginFetchStatus: PluginPanelsFetchStatus
  installedPluginTabKeys: Set<string>
  /** Opens a main-location panel as a workspace tab; false when the key is not one, so the caller routes the sidebar. */
  openMainPanelTab: (tabKey: string) => boolean
}

export function useRightSidebarActivityItems({
  rightSidebarOpen
}: {
  rightSidebarOpen: boolean
}): RightSidebarActivityItems {
  const explorerShortcut = useShortcutLabel('sidebar.explorer.toggle')
  const sourceControlShortcut = useShortcutLabel('sidebar.sourceControl.toggle')
  const checksShortcut = useShortcutLabel('sidebar.checks.toggle')
  const portsShortcut = useShortcutLabel('sidebar.ports.toggle')
  const activeWorktreeId = useAppStore((s) => (rightSidebarOpen ? s.activeWorktreeId : null))
  // Plain folder projects have no Git, but a folder workspace can aggregate many repos.
  const activeWorktree = useAppStore((s) =>
    activeWorktreeId ? (s.getKnownWorktreeById(activeWorktreeId) ?? null) : null
  )
  const activeRepo = useRepoById(activeWorktree?.repoId ?? null)
  const activeWorkspaceScope = parseWorkspaceKey(activeWorktreeId ?? '')
  const isFolderWorkspace = activeWorkspaceScope?.type === 'folder'
  const isFolder = isFolderWorkspace || (activeRepo ? isFolderRepo(activeRepo) : false)
  const hasReviewNotes = useVisibleWorktreeDiffComments(activeWorktreeId).comments.length > 0
  // Why the owner: a managed server's workspace names its server, not an SSH connection.
  const hasRemoteHost = useAppStore((s) =>
    portsPanelReachesRemoteHost(
      portsPanelHostForOwnerKey(getPortsPanelOwnerKey(s, activeWorktreeId))
    )
  )
  const pluginSystemEnabled = useAppStore((s) => s.settings?.pluginSystemEnabled === true)
  const pluginPanels = usePluginPanels()
  const visiblePluginPanels = useMemo(
    () => (pluginSystemEnabled ? pluginPanels : []),
    [pluginPanels, pluginSystemEnabled]
  )
  const installedPlugins = usePluginPanelsStore((s) => s.plugins)
  const pluginFetchStatus = usePluginPanelsStore((s) => s.fetchStatus)
  const pluginPanelErrors = usePluginPanelsStore((s) => s.panelErrors)
  const installedPluginTabKeys = useMemo(
    () => collectInstalledPluginTabKeys(installedPlugins),
    [installedPlugins]
  )

  const panelBadges = usePluginPanelBadges(visiblePluginPanels, installedPlugins)
  const mainPanelTabKeys = useMemo(
    () =>
      new Set<string>(
        visiblePluginPanels
          .filter((panel) => panel.location === 'main')
          .map((panel) => panel.tabKey)
      ),
    [visiblePluginPanels]
  )
  const openMainPanelTab = useCallback(
    (tabKey: string): boolean => {
      if (!mainPanelTabKeys.has(tabKey)) {
        return false
      }
      const target = panelBadges?.[tabKey]?.open
      if (target) {
        const { pluginKey, panelId, slotId, projectKey } = target
        openPluginPanelFromHost(pluginKey, panelId, { slotId, projectKey })
        return true
      }
      const { activeWorktreeId: worktreeId, setActiveView } = useAppStore.getState()
      if (worktreeId) {
        setActiveView('terminal')
        ensurePluginTab(worktreeId, tabKey)
      }
      return true
    },
    [mainPanelTabKeys, panelBadges]
  )

  const sourceControlDirtyItemOverride = useSourceControlDirtyItemOverride()
  const avatarActivityItems = useAvatarActivityItems()
  const needsYouActivityItems = useNeedsYouActivityItems()
  const botsAvailable = useBotsAvailable()
  const botsActivityItems = useMemo<ActivityBarItem[]>(
    () =>
      botsAvailable
        ? [
            {
              id: 'bots',
              icon: MessagesSquare,
              title: translate('components.avatar.bots.title', 'Bots'),
              shortcut: ''
            }
          ]
        : [],
    [botsAvailable]
  )
  const sidebarViewAllowed = useAppStore((s) => canShowRightSidebarForView(s.activeView))

  const activityItems = useMemo<ActivityBarItem[]>(
    () => [
      ...needsYouActivityItems,
      ...avatarActivityItems,
      ...botsActivityItems,
      {
        id: 'explorer',
        icon: Files,
        title: translate('auto.components.right.sidebar.index.8bc2bbc3a0', 'Explorer'),
        shortcut: explorerShortcut === 'Unassigned' ? '' : explorerShortcut
      },
      {
        id: 'vault',
        icon: AgentSessionHistoryIcon,
        title: translate('auto.components.right.sidebar.index.aiVaultSessionHistory', 'Agents'),
        shortcut: ''
      },
      getSessionInfoActivityItem(),
      {
        id: 'workspaces',
        icon: Workflow,
        title: translate(
          'auto.components.right.sidebar.index.folderWorkspaces',
          'Attached worktrees'
        ),
        shortcut: '',
        folderOnly: true
      },
      {
        id: 'pr-checks',
        icon: ListChecks,
        title: translate('auto.components.right.sidebar.index.parentPrChecks', 'PR Checks'),
        shortcut: '',
        folderOnly: true
      },
      {
        id: 'source-control',
        icon: GitBranch,
        title: translate('auto.components.right.sidebar.index.0314901467', 'Source Control'),
        shortcut: sourceControlShortcut === 'Unassigned' ? '' : sourceControlShortcut,
        ...sourceControlDirtyItemOverride,
        // A folder project has nothing but its review notes there.
        gitOnly: !isFolderWorkspace && !hasReviewNotes
      },
      {
        id: 'checks',
        icon: ListChecks,
        title: translate('auto.components.right.sidebar.index.83a10e3c44', 'Checks'),
        shortcut: checksShortcut === 'Unassigned' ? '' : checksShortcut,
        gitOnly: true
      },
      {
        id: 'ports',
        icon: Plug,
        title: translate('auto.components.right.sidebar.index.441733b630', 'Ports'),
        shortcut: portsShortcut === 'Unassigned' ? '' : portsShortcut,
        remoteHostOnly: true
      },
      // Why: plugin panels append after the built-in tabs so core navigation
      // keeps stable positions regardless of which plugins are installed.
      ...getPluginPanelActivityItems(visiblePluginPanels, pluginPanelErrors, panelBadges)
    ],
    [
      avatarActivityItems,
      botsActivityItems,
      checksShortcut,
      explorerShortcut,
      hasReviewNotes,
      panelBadges,
      isFolderWorkspace,
      needsYouActivityItems,
      pluginPanelErrors,
      visiblePluginPanels,
      portsShortcut,
      sourceControlDirtyItemOverride,
      sourceControlShortcut
    ]
  )

  // These panels are global, even when the active view hides workspace tools.
  const alwaysOnItems = useMemo(
    () => [...needsYouActivityItems, ...avatarActivityItems, ...botsActivityItems],
    [needsYouActivityItems, avatarActivityItems, botsActivityItems]
  )
  const visibleItems = useMemo(
    () =>
      !sidebarViewAllowed && alwaysOnItems.length > 0
        ? alwaysOnItems
        : getVisibleRightSidebarActivityItems(activityItems, {
            isFolder,
            isFolderWorkspace,
            hasRemoteHost
          }),
    [activityItems, alwaysOnItems, isFolder, isFolderWorkspace, hasRemoteHost, sidebarViewAllowed]
  )

  const activeFolderWorkspaceKey = isFolderWorkspace ? (activeWorktreeId ?? null) : null

  return {
    visibleItems,
    activeFolderWorkspaceKey,
    pluginSystemEnabled,
    pluginFetchStatus,
    installedPluginTabKeys,
    openMainPanelTab
  }
}
