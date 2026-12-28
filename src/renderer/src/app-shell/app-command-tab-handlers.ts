import {
  canDispatchWorkspaceTabCommand,
  dispatchWorkspaceTabCommand,
  type WorkspaceTabCommand
} from '@/lib/workspace-tab-commands'
import { TOGGLE_QUICK_COMMANDS_MENU_EVENT } from '@/lib/quick-commands-menu-events'
import { showClientCreationActionError } from '@/lib/client-creation-action-error'
import { resolveBrowserSourceUnifiedTab } from '@/lib/browser-workspace-source-resolution'
import type { AppCommandDispatchOptions, AppCommandTabResult } from '@/lib/app-command-dispatch'
import type { TabSplitDirection } from '@/store/slices/tabs/tabs-slice-contract'
import {
  findFolderWorkspaceOwner,
  getExecutionHostIdForFolderWorkspace
} from '@/lib/folder-workspace-runtime-owner'
import { getAllWorktreesFromState, getRepoMapFromState } from '@/store/selectors'
import type { HoveredWorkspaceDeleteTarget } from '../components/sidebar/hovered-workspace-delete'
import { getDeleteStateForWorktreeHost } from '../components/sidebar/worktree-delete-state-host-match'
import type { Worktree } from '../../../shared/worktree/types'
import { getWorktreeExecutionHostId, type ExecutionHostId } from '../../../shared/execution-host'
import { folderWorkspaceKey, parseWorkspaceKey } from '../../../shared/workspace-scope'
import { launchAgentInNewTab, type LaunchAgentInNewTabResult } from '@/lib/launch-agent-in-new-tab'
import { launchChatInNewTab, type LaunchChatInNewTabArgs } from '@/lib/launch-chat-in-new-tab'
import { reportChatLaunchRefusal } from '../components/chat-plugin/chat-unavailable-dialog-store'
import { isChatProviderAgent } from '../../../shared/chat-provider'
import { canLaunchAgentInNewTab } from '@/lib/launch-agent-in-new-tab-check'
import { newAgentLaunchRequestId } from '@/lib/agent-launch-request-id'
import { readDetectedAgentsForWorktree } from '@/lib/agent-detection-target-inventory'
import { resolveDefaultAgentForNewTab } from '@/lib/agent-tab-shortcuts'
import { createNewTerminalTab } from '../components/terminal/terminal-tab-create'
import { captureAgentTabLaunchContext } from '../components/agent-tab-launch-context'
import { useAppStore } from '../store'
import { ALL_TUI_AGENTS } from '../../../shared/tui-agent-display-names'
import {
  PI_BOLT_TAB_ACTION_ID,
  agentTabActionId,
  type KeybindingActionId
} from '../../../shared/keybindings'
import { PI_BOLT_AGENT_ID, piBoltIsDefault } from '../../../shared/plugins/pi-bolt-agent-id'
import type { StructuredAgentId } from '../../../shared/agent-session-provider-handle'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../shared/constants'

type AppStoreState = ReturnType<typeof useAppStore.getState>

/** What a tab command needs from the handler map that composes it. */
export type TabCommandContext = {
  options: Pick<AppCommandDispatchOptions, 'worktreeId' | 'sourceBrowserPageId'>
  /** Records why the handler declined and returns false so callers can `return decline(...)`. */
  decline: (actionId: KeybindingActionId, reason: string) => false
  claim: (actionId: KeybindingActionId, run: () => void) => boolean
  reportTab?: (tab: AppCommandTabResult | undefined) => void
  floatingWorkspaceFocused: boolean
  /** Claims only when `check` passes and then `run` reports it acted; a probe runs `check` alone. */
  claimWhen: (
    actionId: KeybindingActionId,
    action: { check: () => boolean; run: () => boolean },
    reason: string
  ) => boolean
  /** The workspace an active-workspace action acts on, or null after recording why it cannot. */
  requireActiveWorkspace: (actionId: KeybindingActionId) => string | null
}

/**
 * An RPC delete names its workspace; unlike the shortcut it never falls back to the hovered row.
 * A workspace id repeats across hosts, so `hostId` picks the copy, and an id that several hosts
 * publish with no host given declines instead of picking one.
 */
export function resolveExplicitWorkspaceDeleteTarget(
  store: AppStoreState,
  workspaceId: string,
  hostId?: ExecutionHostId
): { target: HoveredWorkspaceDeleteTarget } | { reason: string } {
  const scope = parseWorkspaceKey(workspaceId)
  const folderWorkspaceId =
    scope?.type === 'folder'
      ? scope.folderWorkspaceId
      : store.folderWorkspaces.some((workspace) => workspace.id === workspaceId)
        ? workspaceId
        : null
  if (folderWorkspaceId !== null) {
    if (!findFolderWorkspaceOwner(store, folderWorkspaceId)) {
      return { reason: `folder workspace ${folderWorkspaceId} was not found` }
    }
    return {
      target: {
        kind: 'folder',
        executionHostId: getExecutionHostIdForFolderWorkspace(store, folderWorkspaceId),
        folderWorkspaceId,
        workspaceKey: folderWorkspaceKey(folderWorkspaceId)
      }
    }
  }
  const worktreeId = scope?.type === 'worktree' ? scope.worktreeId : workspaceId
  const repoMap = getRepoMapFromState(store)
  const hostOf = (candidate: Worktree): ExecutionHostId =>
    getWorktreeExecutionHostId(candidate, repoMap.get(candidate.repoId))
  const sameId = getAllWorktreesFromState(store).filter((candidate) => candidate.id === worktreeId)
  const candidates = hostId ? sameId.filter((candidate) => hostOf(candidate) === hostId) : sameId
  const hosts = [...new Set(candidates.map(hostOf))].toSorted()
  if (hosts.length > 1) {
    return {
      reason: `workspace ${workspaceId} exists on several hosts (${hosts.join(', ')}); name one`
    }
  }
  const worktree = candidates[0]
  if (!worktree) {
    return {
      reason: hostId
        ? `workspace ${workspaceId} was not found on host ${hostId}`
        : `workspace ${workspaceId} was not found`
    }
  }
  if (worktree.isMainWorktree) {
    return { reason: 'the main worktree cannot be deleted' }
  }
  if (getDeleteStateForWorktreeHost(worktree, store.deleteStateByWorktreeId)?.isDeleting) {
    return { reason: `workspace ${workspaceId} is already being deleted` }
  }
  return { target: { kind: 'worktree', worktree } }
}

type TabCommandFactory = (context: TabCommandContext) => () => boolean

function activeGroupIdFor(store: AppStoreState, worktreeId: string): string | undefined {
  return store.activeGroupIdByWorktree[worktreeId] ?? store.groupsByWorktree[worktreeId]?.[0]?.id
}

function openNewTerminalTab(worktreeId: string): AppCommandTabResult | undefined {
  const store = useAppStore.getState()
  const targetGroupId = activeGroupIdFor(store, worktreeId)
  // the store action resolves the target from the active workspace, so only the active one may use it
  if (targetGroupId && store.activeWorktreeId === worktreeId) {
    return store.openNewTerminalTabInActiveWorkspace(targetGroupId)
  }
  return createNewTerminalTab(worktreeId)
}

function reportCreatedTab(context: TabCommandContext, tab: AppCommandTabResult | undefined): void {
  const result =
    typeof tab === 'string'
      ? tab
      : tab?.catch((error: unknown) => {
          showClientCreationActionError(error)
          return undefined
        })
  context.reportTab?.(result)
}

function reportAgentTab(
  context: TabCommandContext,
  worktreeId: string,
  launch: NonNullable<LaunchAgentInNewTabResult>
): void {
  if (!context.reportTab) {
    return
  }
  if (launch.surface.kind !== 'host-published') {
    context.reportTab(launch.surface.tabId)
  } else if (launch.terminalCompletion) {
    reportCreatedTab(
      context,
      launch.terminalCompletion.then((completion) => completion.tabId)
    )
  } else if (launch.structuredSettlement) {
    reportCreatedTab(
      context,
      launch.structuredSettlement.then((result) =>
        result.kind === 'structured'
          ? useAppStore
              .getState()
              .unifiedTabsByWorktree[worktreeId]?.find(
                (tab) => tab.contentType === 'agent-session' && tab.entityId === result.sessionId
              )?.id
          : undefined
      )
    )
  }
}

function openBrowserTab(
  actionId: 'tab.newBrowser' | 'tab.newBrowserSplitRight',
  splitDirection?: TabSplitDirection
): TabCommandFactory {
  return (context) => () => {
    const worktreeId = context.requireActiveWorkspace(actionId)
    if (worktreeId === null) {
      return false
    }
    const store = useAppStore.getState()
    const { sourceBrowserPageId } = context.options
    const groupId = sourceBrowserPageId
      ? resolveBrowserSourceUnifiedTab(store, sourceBrowserPageId, worktreeId)?.groupId
      : activeGroupIdFor(store, worktreeId)
    if (!groupId) {
      return context.decline(actionId, `no source tab group in workspace ${worktreeId}`)
    }
    return context.claim(actionId, () => {
      reportCreatedTab(context, store.openNewBrowserTabInActiveWorkspace(groupId, splitDirection))
    })
  }
}

function tabCommandAction(command: WorkspaceTabCommand): {
  check: () => boolean
  run: () => boolean
} {
  return {
    check: () => canDispatchWorkspaceTabCommand(command),
    run: () => dispatchWorkspaceTabCommand(command)
  }
}

function switchTab(
  actionId: KeybindingActionId,
  direction: number,
  scope: 'same-type' | 'all-types' | 'terminal'
): TabCommandFactory {
  return (context) => () => {
    const worktreeId = context.requireActiveWorkspace(actionId)
    return (
      worktreeId !== null &&
      context.claimWhen(
        actionId,
        tabSwitchAction(context, worktreeId, { type: 'switch', direction, scope }),
        'no other tab to switch to'
      )
    )
  }
}

function tabSwitchAction(
  context: TabCommandContext,
  worktreeId: string,
  command: Extract<WorkspaceTabCommand, { type: 'switch' | 'previous-recent' }>
) {
  const action = tabCommandAction(command)
  return {
    check: action.check,
    run: () => {
      if (!context.reportTab) {
        return action.run()
      }
      const target = context.floatingWorkspaceFocused ? FLOATING_TERMINAL_WORKTREE_ID : worktreeId
      const before = useAppStore.getState().getActiveTab(target)?.id
      if (!action.run()) {
        return false
      }
      const after = useAppStore.getState().getActiveTab(target)?.id
      if (after !== before) {
        context.reportTab(after)
      }
      return true
    }
  }
}

function launchChatTab(
  context: TabCommandContext,
  actionId: KeybindingActionId,
  worktreeId: string,
  engine?: StructuredAgentId
): boolean {
  return context.claimWhen(
    actionId,
    {
      check: () => true,
      run: () => {
        const { groupId, focusIntent } = captureAgentTabLaunchContext(worktreeId)
        const request: LaunchChatInNewTabArgs = {
          worktreeId,
          groupId,
          focusIntent,
          launchSource: 'shortcut',
          ...(engine ? { engine } : {})
        }
        const launch = launchChatInNewTab(request).then((outcome) => {
          if (outcome.kind === 'refused') {
            reportChatLaunchRefusal(outcome, request)
            return undefined
          }
          return outcome.tabId ?? undefined
        })
        reportCreatedTab(context, launch)
        return true
      }
    },
    'could not open a chat'
  )
}

/** The dedicated Pi-Bolt chord: an explicit Pi-Bolt chat in the focused workspace (the floating
 *  panel's workspace while it has focus), never a terminal and never another engine. */
const launchPiBoltTab: TabCommandFactory = (context) => () => {
  const worktreeId = context.floatingWorkspaceFocused
    ? FLOATING_TERMINAL_WORKTREE_ID
    : context.requireActiveWorkspace(PI_BOLT_TAB_ACTION_ID)
  return worktreeId === null
    ? false
    : launchChatTab(context, PI_BOLT_TAB_ACTION_ID, worktreeId, PI_BOLT_AGENT_ID)
}

function launchAgentTab(actionId: KeybindingActionId, agent: string): TabCommandFactory {
  return (context) => () => {
    const worktreeId = context.requireActiveWorkspace(actionId)
    if (worktreeId === null) {
      return false
    }
    const store = useAppStore.getState()
    const resolvedAgent =
      agent === 'default'
        ? resolveDefaultAgentForNewTab({
            defaultTuiAgent: store.settings?.defaultTuiAgent,
            detectedAgentIds: readDetectedAgentsForWorktree(store, worktreeId),
            disabledTuiAgents: store.settings?.disabledTuiAgents,
            defaultAgentOpensChat: store.settings?.defaultAgentOpensChat === true
          })
        : ALL_TUI_AGENTS.find((candidate) => candidate === agent)
    if (!resolvedAgent) {
      return context.decline(actionId, 'no agent CLI is detected for this workspace')
    }
    if (isChatProviderAgent(resolvedAgent)) {
      // Why: a Pi-Bolt default names its engine explicitly, so an unavailable Pi-Bolt refuses
      // here instead of resolving to another chat engine.
      const engine =
        agent === 'default' && piBoltIsDefault(store.settings) ? PI_BOLT_AGENT_ID : undefined
      const targetWorktreeId =
        engine === PI_BOLT_AGENT_ID && context.floatingWorkspaceFocused
          ? FLOATING_TERMINAL_WORKTREE_ID
          : worktreeId
      return launchChatTab(context, actionId, targetWorktreeId, engine)
    }
    return context.claimWhen(
      actionId,
      {
        check: () =>
          canLaunchAgentInNewTab(useAppStore.getState(), { agent: resolvedAgent, worktreeId }),
        run: () => {
          const { groupId, focusIntent } = captureAgentTabLaunchContext(worktreeId)
          const launch = launchAgentInNewTab({
            requestId: newAgentLaunchRequestId(),
            focusIntent,
            requestedSurface: 'terminal',
            agent: resolvedAgent,
            worktreeId,
            groupId,
            launchSource: 'shortcut'
          })
          if (!launch) {
            return false
          }
          reportAgentTab(context, worktreeId, launch)
          return true
        }
      },
      `could not build a launch command for ${resolvedAgent}`
    )
  }
}

const TAB_FACTORIES: Partial<Record<KeybindingActionId, TabCommandFactory>> = {
  'tab.nextSameType': switchTab('tab.nextSameType', 1, 'same-type'),
  'tab.previousSameType': switchTab('tab.previousSameType', -1, 'same-type'),
  'tab.nextAllTypes': switchTab('tab.nextAllTypes', 1, 'all-types'),
  'tab.previousAllTypes': switchTab('tab.previousAllTypes', -1, 'all-types'),
  'tab.nextTerminal': switchTab('tab.nextTerminal', 1, 'terminal'),
  'tab.previousTerminal': switchTab('tab.previousTerminal', -1, 'terminal'),
  'tab.previousRecent': (context) => () => {
    const worktreeId = context.requireActiveWorkspace('tab.previousRecent')
    return (
      worktreeId !== null &&
      context.claimWhen(
        'tab.previousRecent',
        tabSwitchAction(context, worktreeId, { type: 'previous-recent' }),
        'no previously used tab to switch to'
      )
    )
  },
  'tab.close': (context) => () => {
    const { worktreeId } = context.options
    if (worktreeId) {
      const tab = useAppStore.getState().getActiveTab(worktreeId)
      if (!tab) {
        return context.decline('tab.close', `no focused tab in workspace ${worktreeId}`)
      }
      return context.claimWhen(
        'tab.close',
        tabCommandAction({
          type: 'close',
          target: { kind: 'tab', worktreeId, tabId: tab.id }
        }),
        `the tab in workspace ${worktreeId} could not be closed`
      )
    }
    const activeWorktreeId = context.requireActiveWorkspace('tab.close')
    if (activeWorktreeId === null) {
      return false
    }
    return context.claimWhen(
      'tab.close',
      tabCommandAction({ type: 'close' }),
      `no focused tab in workspace ${activeWorktreeId}`
    )
  },
  'tab.reopenClosed': (context) => () => {
    const worktreeId =
      context.options.worktreeId ?? context.requireActiveWorkspace('tab.reopenClosed')
    if (worktreeId === null) {
      return false
    }
    return context.claimWhen(
      'tab.reopenClosed',
      {
        check: () =>
          (useAppStore.getState().recentlyClosedTabKindsByWorktree[worktreeId]?.length ?? 0) > 0,
        run: () => {
          try {
            const store = useAppStore.getState()
            const before = context.reportTab ? store.getActiveTab(worktreeId)?.id : undefined
            const reopened = store.reopenClosedTab(worktreeId)
            if (reopened && context.reportTab) {
              const after = useAppStore.getState().getActiveTab(worktreeId)?.id
              if (after !== before) {
                context.reportTab(after)
              }
            }
            return reopened
          } catch (error) {
            showClientCreationActionError(error)
            return true
          }
        }
      },
      `no recently closed tab to reopen in workspace ${worktreeId}`
    )
  },
  'tab.openQuickCommandsMenu': (context) => () =>
    context.claim('tab.openQuickCommandsMenu', () =>
      window.dispatchEvent(new CustomEvent(TOGGLE_QUICK_COMMANDS_MENU_EVENT))
    ),
  'tab.newTerminal': (context) => () => {
    const worktreeId = context.requireActiveWorkspace('tab.newTerminal')
    return worktreeId === null
      ? false
      : context.claim('tab.newTerminal', () =>
          reportCreatedTab(context, openNewTerminalTab(worktreeId))
        )
  },
  'tab.newBrowser': openBrowserTab('tab.newBrowser'),
  'tab.newBrowserSplitRight': openBrowserTab('tab.newBrowserSplitRight', 'right'),
  'tab.newMarkdown': (context) => () => {
    const worktreeId = context.requireActiveWorkspace('tab.newMarkdown')
    if (worktreeId === null) {
      return false
    }
    const groupId = activeGroupIdFor(useAppStore.getState(), worktreeId)
    if (!groupId) {
      return context.decline('tab.newMarkdown', `no tab group in workspace ${worktreeId}`)
    }
    return context.claim('tab.newMarkdown', () => {
      reportCreatedTab(context, useAppStore.getState().openNewMarkdownInActiveWorkspace(groupId))
    })
  },
  'tab.newAgent': launchAgentTab('tab.newAgent', 'default'),
  'tab.newPiBolt': launchPiBoltTab
}

for (const agent of ALL_TUI_AGENTS) {
  const actionId = agentTabActionId(agent)
  TAB_FACTORIES[actionId] = launchAgentTab(actionId, agent)
}

/** Tab switching, closing, reopening and creation commands, keyed by action id. */
export const TAB_COMMAND_FACTORIES: Readonly<
  Partial<Record<KeybindingActionId, TabCommandFactory>>
> = TAB_FACTORIES
