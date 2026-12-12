import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/constants'
import { parseWorkspaceKey } from '../../../../shared/workspace-scope'
import { focusTerminalTabSurface } from '@/lib/focus-terminal-tab-surface'
import { runtimeEnvironmentIdWithLegacyFallbackUnlessTwin } from '@/lib/worktree-runtime-owner'
import { resolveWorktreeOperationRouteResult } from '@/lib/worktree-operation-route'
import { isWebClientLocation } from '@/lib/web-client-location'
import type { TerminalSlice, TerminalStoreGet, TerminalStoreSet } from './terminal-state'
import { resolveTabCreationTarget } from '../slices/tab-group-state'
import { createBrowserUuid } from '@/lib/browser-uuid'

export function createActiveWorkspaceTerminalActions(
  _set: TerminalStoreSet,
  get: TerminalStoreGet
): Pick<TerminalSlice, 'openNewTerminalTabInActiveWorkspace'> {
  return {
    openNewTerminalTabInActiveWorkspace: async (target, shellOverride, options) => {
      const state = get()
      const { worktreeId, groupId } = resolveTabCreationTarget(state, target)
      if (!worktreeId) {
        return
      }
      if (worktreeId === FLOATING_TERMINAL_WORKTREE_ID) {
        // Floating terminals are local even while a paired workspace is selected.
        const id = createBrowserUuid()
        get().createTab(worktreeId, groupId, shellOverride, {
          id,
          ...(options?.startupCwd ? { startupCwd: options.startupCwd } : {})
        })
        focusTerminalTabSurface(id, undefined, { allowUnscopedFallback: false })
        return id
      }
      const workspaceScope = parseWorkspaceKey(worktreeId)
      const worktreeRoute =
        workspaceScope?.type === 'folder'
          ? null
          : resolveWorktreeOperationRouteResult(state, worktreeId)
      if (worktreeRoute && worktreeRoute.kind !== 'resolved') {
        return
      }
      const runtimeEnvironmentId = worktreeRoute
        ? worktreeRoute.route.runtimeEnvironmentId
        : runtimeEnvironmentIdWithLegacyFallbackUnlessTwin(state, worktreeId)
      if (runtimeEnvironmentId) {
        const { createWebRuntimeSessionTerminal } =
          await import('@/runtime/web-runtime-terminal-creation')
        let tabId: string | undefined
        await createWebRuntimeSessionTerminal(
          {
            worktreeId,
            environmentId: runtimeEnvironmentId,
            targetGroupId: groupId,
            ...(shellOverride ? { shell: shellOverride } : {}),
            ...(options?.startupCwd ? { cwd: options.startupCwd } : {}),
            activate: true
          },
          {
            onCreatedTab: (id) => {
              tabId = id
            }
          }
        )
        return tabId
      }
      if (isWebClientLocation()) {
        return
      }
      const terminal =
        shellOverride || options?.startupCwd
          ? get().createTab(worktreeId, groupId, shellOverride, {
              id: createBrowserUuid(),
              ...(options?.startupCwd ? { startupCwd: options.startupCwd } : {})
            })
          : get().createTab(worktreeId, groupId)
      get().setActiveTab(terminal.id)
      get().setActiveTabType('terminal', worktreeId)
      const latest = get()
      const currentTerminals = latest.tabsByWorktree[worktreeId] ?? []
      const currentEditors = latest.openFiles.filter((file) => file.worktreeId === worktreeId)
      const currentBrowsers = latest.browserTabsByWorktree[worktreeId] ?? []
      const stored = latest.tabBarOrderByWorktree[worktreeId]
      const validIds = new Set([
        ...currentTerminals.map((tab) => tab.id),
        ...currentEditors.map((file) => file.id),
        ...currentBrowsers.map((tab) => tab.id)
      ])
      const base = (stored ?? []).filter((id) => validIds.has(id))
      const inBase = new Set(base)
      for (const id of validIds) {
        if (!inBase.has(id)) {
          base.push(id)
        }
      }
      // Why: Cmd+J shares the titlebar-button creation path, so append the new terminal after mixed editor/browser tabs, not first.
      get().setTabBarOrder(worktreeId, [...base.filter((id) => id !== terminal.id), terminal.id])
      focusTerminalTabSurface(terminal.id)
      return terminal.id
    }
  }
}
