import { useCallback } from 'react'
import { toast } from 'sonner'
import { isChatProviderAgent, type ChatProviderId } from '../../../shared/chat-provider'
import type { TuiAgent } from '../../../shared/tui-agent'
import { useAppStore } from '../store'
import { focusTerminalTabSurface } from '@/lib/focus-terminal-tab-surface'
import { createBrowserUuid } from '@/lib/browser-uuid'
import { createWebRuntimeSessionBrowserTab } from '@/runtime/web-runtime-browser-creation'
import { createWebRuntimeSessionTerminal } from '@/runtime/web-runtime-terminal-creation'
import { isWebRuntimeSessionActive } from '@/runtime/web-runtime-session-environment'
import { openMobileEmulatorTab } from '@/lib/open-mobile-emulator-tab'
import { launchAgentInNewTab } from '@/lib/launch-agent-in-new-tab'
import { chatLaunchRefusalText, launchChatInNewTab } from '@/lib/launch-chat-in-new-tab'
import { persistAgentLaunchTabOrder } from '@/lib/launch-agent-tab-order'
import { newAgentLaunchRequestId } from '@/lib/agent-launch-request-id'
import {
  captureAgentTabLaunchContext,
  type AgentTabLaunchContext
} from './agent-tab-launch-context'
import { buildDuplicatedBrowserTabOptions } from '@/lib/duplicate-browser-tab-options'
import { browserWorkspaceHasRemoteOwner } from '@/runtime/remote-browser-tab-ownership'
import { getClientCreationActionPolicy } from '@/lib/client-creation-action-policy'
import { showClientCreationActionError } from '@/lib/client-creation-action-error'
import { openTabBarEntry, type TabCreateEntryArgs } from './tab-bar/tab-create-entry-action'
import { translate } from '@/i18n/i18n'
import { getActiveWorktreeRuntimeEnvironmentId } from './terminal-workspace-model'
import type { TerminalColdActivationController } from './terminal-cold-activation'
import type { TabSplitDirection } from '@/store/slices/tabs/tabs-slice-contract'

export function useTerminalCreateActions(controller: TerminalColdActivationController) {
  const {
    activeWorktreeId,
    createBrowserTab,
    createTab,
    openNewBrowserTabInActiveWorkspace,
    openNewMarkdownInActiveWorkspace,
    openNewTerminalTabInActiveWorkspace,
    setActiveTabType
  } = controller
  const handleNewTab = useCallback(
    (shellOverride?: string) => {
      if (!activeWorktreeId) {
        return
      }
      const targetGroupId =
        useAppStore.getState().activeGroupIdByWorktree[activeWorktreeId] ??
        useAppStore.getState().groupsByWorktree[activeWorktreeId]?.[0]?.id
      const runtimeEnvironmentId = getActiveWorktreeRuntimeEnvironmentId(activeWorktreeId)
      if (isWebRuntimeSessionActive(runtimeEnvironmentId)) {
        void createWebRuntimeSessionTerminal({
          worktreeId: activeWorktreeId,
          environmentId: runtimeEnvironmentId,
          targetGroupId,
          shell: shellOverride,
          activate: true
        })
        return
      }
      if (!shellOverride && targetGroupId) {
        void openNewTerminalTabInActiveWorkspace(targetGroupId)
        return
      }
      const tabId = createBrowserUuid()
      createTab(activeWorktreeId, undefined, shellOverride, { id: tabId })
      setActiveTabType('terminal', activeWorktreeId)
      persistAgentLaunchTabOrder(activeWorktreeId, tabId)
      focusTerminalTabSurface(tabId)
    },
    [activeWorktreeId, createTab, openNewTerminalTabInActiveWorkspace, setActiveTabType]
  )

  const handleNewAgentTab = useCallback(
    (agent: TuiAgent | ChatProviderId, context?: AgentTabLaunchContext) => {
      if (!activeWorktreeId) {
        return
      }
      const { groupId, focusIntent } = context ?? captureAgentTabLaunchContext(activeWorktreeId)
      if (isChatProviderAgent(agent)) {
        void launchChatInNewTab({
          worktreeId: activeWorktreeId,
          groupId,
          focusIntent,
          launchSource: 'shortcut'
        }).then((outcome) => {
          if (outcome.kind === 'refused') {
            toast.error(chatLaunchRefusalText(outcome.reason))
          }
        })
        return
      }
      const result = launchAgentInNewTab({
        requestId: newAgentLaunchRequestId(),
        focusIntent,
        requestedSurface: 'terminal',
        agent,
        worktreeId: activeWorktreeId,
        groupId,
        launchSource: 'shortcut'
      })
      if (!result) {
        toast.error(
          translate(
            'auto.components.Terminal.e57db40c11',
            'Could not build launch command for {{value0}}.',
            { value0: agent }
          )
        )
      }
    },
    [activeWorktreeId]
  )

  const handleNewSimulatorTab = useCallback(() => {
    if (!activeWorktreeId) {
      return
    }
    const targetGroupId =
      useAppStore.getState().activeGroupIdByWorktree[activeWorktreeId] ??
      useAppStore.getState().groupsByWorktree[activeWorktreeId]?.[0]?.id
    void openMobileEmulatorTab(activeWorktreeId, {
      placement: 'rightSplit',
      targetGroupId: targetGroupId ?? undefined
    }).catch(showClientCreationActionError)
  }, [activeWorktreeId])

  const openNewBrowserTab = useCallback(
    (splitDirection?: TabSplitDirection) => {
      if (!activeWorktreeId) {
        return
      }
      const targetGroupId =
        useAppStore.getState().activeGroupIdByWorktree[activeWorktreeId] ??
        useAppStore.getState().groupsByWorktree[activeWorktreeId]?.[0]?.id
      if (targetGroupId) {
        void openNewBrowserTabInActiveWorkspace(targetGroupId, splitDirection).catch(
          showClientCreationActionError
        )
        return
      }
      const state = useAppStore.getState()
      const browserAvailability = getClientCreationActionPolicy(state, activeWorktreeId)[
        'managed-browser'
      ]
      if (browserAvailability.state !== 'enabled') {
        toast.error(browserAvailability.reason)
        return
      }
      const defaultUrl = state.browserDefaultUrl ?? 'about:blank'
      const runtimeEnvironmentId = getActiveWorktreeRuntimeEnvironmentId(activeWorktreeId)
      if (browserAvailability.provider === 'paired-runtime' && runtimeEnvironmentId) {
        void createWebRuntimeSessionBrowserTab({
          worktreeId: activeWorktreeId,
          environmentId: runtimeEnvironmentId,
          url: defaultUrl
        }).catch(showClientCreationActionError)
        return
      }
      createBrowserTab(activeWorktreeId, defaultUrl, {
        title: translate('auto.components.Terminal.37da0d736f', 'New Browser Tab'),
        focusAddressBar: true,
        ...(runtimeEnvironmentId ? { browserRuntimeEnvironmentId: null } : {})
      })
    },
    [activeWorktreeId, createBrowserTab, openNewBrowserTabInActiveWorkspace]
  )
  // Why wrappers: menus pass their select event as the first argument.
  const handleNewBrowserTab = useCallback(() => {
    openNewBrowserTab()
  }, [openNewBrowserTab])
  const handleNewBrowserTabSplitRight = useCallback(() => {
    openNewBrowserTab('right')
  }, [openNewBrowserTab])

  const handleOpenEntry = useCallback(async (args: TabCreateEntryArgs) => {
    await openTabBarEntry(args)
  }, [])

  const handleDuplicateBrowserTab = useCallback(
    (browserTabId: string, sourceUnifiedTabId: string) => {
      if (!activeWorktreeId) {
        return
      }
      const state = useAppStore.getState()
      const tabs = state.browserTabsByWorktree[activeWorktreeId] ?? []
      const source = tabs.find((tab) => tab.id === browserTabId)
      if (!source) {
        return
      }
      const runtimeEnvironmentId = getActiveWorktreeRuntimeEnvironmentId(activeWorktreeId)
      const browserAvailability = getClientCreationActionPolicy(state, activeWorktreeId)[
        'managed-browser'
      ]
      if (browserAvailability.state !== 'enabled') {
        toast.error(browserAvailability.reason)
        return
      }
      if (
        browserAvailability.provider === 'paired-runtime' &&
        runtimeEnvironmentId &&
        browserWorkspaceHasRemoteOwner(state, source.id, runtimeEnvironmentId)
      ) {
        void createWebRuntimeSessionBrowserTab({
          worktreeId: activeWorktreeId,
          environmentId: runtimeEnvironmentId,
          url: source.url,
          profileId: source.sessionProfileId,
          clientAfterTabId: sourceUnifiedTabId
        }).catch(showClientCreationActionError)
        return
      }
      try {
        createBrowserTab(activeWorktreeId, source.url, {
          ...buildDuplicatedBrowserTabOptions(source),
          ...(runtimeEnvironmentId ? { browserRuntimeEnvironmentId: null } : {}),
          afterTabId: sourceUnifiedTabId
        })
      } catch (error) {
        showClientCreationActionError(error)
      }
    },
    [activeWorktreeId, createBrowserTab]
  )

  const handleNewFile = useCallback(async () => {
    if (!activeWorktreeId) {
      return
    }
    const targetGroupId =
      useAppStore.getState().activeGroupIdByWorktree[activeWorktreeId] ??
      useAppStore.getState().groupsByWorktree[activeWorktreeId]?.[0]?.id
    if (!targetGroupId) {
      return
    }
    await openNewMarkdownInActiveWorkspace(targetGroupId)
  }, [activeWorktreeId, openNewMarkdownInActiveWorkspace])

  return {
    handleNewTab,
    handleNewAgentTab,
    handleNewSimulatorTab,
    handleNewBrowserTab,
    handleNewBrowserTabSplitRight,
    handleOpenEntry,
    handleDuplicateBrowserTab,
    handleNewFile
  }
}

export type TerminalCreateController = TerminalColdActivationController &
  ReturnType<typeof useTerminalCreateActions>
