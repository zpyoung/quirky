import { useCallback, useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { isTerminalPaneCloseChord } from '@/components/terminal-pane/terminal-shortcut-policy'
import { floatingTerminalCreateActions } from '@/lib/floating-workspace-tab-creation'
import { dispatchWorkspaceTabCommand } from '@/lib/workspace-tab-commands'
import { activateTabNumberShortcut } from '@/lib/tab-number-shortcuts'
import {
  matchFloatingWorkspacePanelOwnedAction,
  matchFloatingWorkspacePanelShortcut
} from '@/lib/floating-workspace-shortcut-policy'
import { isFloatingWorkspaceTerminalInputTarget } from '@/lib/floating-workspace-terminal-actions'
import { getShortcutPlatform } from '@/lib/shortcut-platform'
import { requestTerminalTabRename } from '@/components/tab-bar/terminal-tab-rename-request'
import { useAppStore } from '@/store'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/constants'
import type { KeybindingContext, KeybindingMatchOptions } from '../../../../shared/keybindings'
import type {
  FloatingPanelShortcutInput,
  FloatingPanelShortcutResolution,
  FloatingShortcutOutcome
} from './floating-terminal-panel-types'
import type { FloatingWorkspaceChromeModel } from './use-floating-workspace-chrome-model'
import type { FloatingTerminalPanelLocalState } from './use-floating-terminal-panel-local-state'
import type { FloatingTerminalPanelMaximize } from './use-floating-terminal-panel-maximize'

const FLOATING_TERMINAL_SHORTCUT_SURFACE_SELECTOR = '[data-floating-terminal-shortcut-surface]'

type FloatingTerminalPanelShortcutsInput = Pick<
  FloatingWorkspaceChromeModel,
  'activeTab' | 'hasVisibleFloatingTabs'
> &
  Pick<FloatingTerminalPanelLocalState, 'panelRef'> &
  FloatingTerminalPanelMaximize & {
    open: boolean
    onOpenChange: (open: boolean) => void
  }

export function useFloatingTerminalPanelShortcuts({
  activeTab,
  hasVisibleFloatingTabs,
  panelRef,
  toggleMaximized,
  open,
  onOpenChange
}: FloatingTerminalPanelShortcutsInput) {
  // Why the tab (not a pane): with an xterm focused the capture policy defers to the terminal's
  // own dispatch, which closes the active pane; outside terminal focus the close targets the tab,
  // matching the main workspace's strip-close semantics.
  const closeActiveTab = useCallback(() => {
    if (activeTab) {
      dispatchWorkspaceTabCommand({
        type: 'close',
        target: { kind: 'tab', worktreeId: FLOATING_TERMINAL_WORKTREE_ID, tabId: activeTab.id }
      })
    }
  }, [activeTab])

  const resolveFloatingPanelShortcut = useCallback(
    (input: FloatingPanelShortcutInput): FloatingPanelShortcutResolution | null => {
      const state = useAppStore.getState()
      const platform = getShortcutPlatform()
      const terminalShortcutPolicy = state.settings?.terminalShortcutPolicy
      const isFloatingTerminalInput = isFloatingWorkspaceTerminalInputTarget(input.target)
      const context: KeybindingContext = input.doubleTapModifier
        ? 'app'
        : isFloatingTerminalInput
          ? 'terminal'
          : 'app'
      const matchOptions: KeybindingMatchOptions = { context, terminalShortcutPolicy }
      const floatingChromeMatchOptions: KeybindingMatchOptions =
        isFloatingTerminalInput && terminalShortcutPolicy === 'terminal-first'
          ? { context: 'app', terminalShortcutPolicy }
          : matchOptions
      const ownedAction = matchFloatingWorkspacePanelOwnedAction(
        input,
        platform,
        state.keybindings,
        matchOptions
      )
      if (ownedAction !== null && ownedAction !== 'tab.close') {
        return { kind: 'create', action: ownedAction }
      }
      const focusedFloatingTerminal =
        isFloatingTerminalInput && activeTab?.contentType === 'terminal'
      if (
        ownedAction === 'tab.close' ||
        (focusedFloatingTerminal &&
          isTerminalPaneCloseChord(input, platform, state.keybindings, matchOptions, matchOptions))
      ) {
        return { kind: 'close', focusedFloatingTerminal }
      }
      const panelShortcut = matchFloatingWorkspacePanelShortcut(
        input,
        platform,
        state.keybindings,
        matchOptions,
        floatingChromeMatchOptions
      )
      if (panelShortcut === null) {
        return null
      }
      return panelShortcut.kind === 'index'
        ? { kind: 'index', index: panelShortcut.index }
        : { kind: 'chrome', action: panelShortcut.action }
    },
    [activeTab]
  )

  const applyFloatingPanelShortcut = useCallback(
    (
      resolution: FloatingPanelShortcutResolution,
      input: FloatingPanelShortcutInput,
      consume: () => void
    ): FloatingShortcutOutcome => {
      if (resolution.kind === 'create') {
        consume()
        if (resolution.action === 'tab.newTerminal') {
          floatingTerminalCreateActions.createFloatingTerminalTab()
        } else if (resolution.action === 'tab.newBrowser') {
          floatingTerminalCreateActions.createFloatingBrowserTab()
        } else if (resolution.action === 'tab.newMarkdown') {
          floatingTerminalCreateActions.createFloatingMarkdownTab()
        } else {
          floatingTerminalCreateActions.openFloatingMarkdownTab()
        }
        return 'handled'
      }
      if (resolution.kind === 'close') {
        if (resolution.focusedFloatingTerminal) {
          if (input.doubleTapModifier) {
            consume()
            closeActiveTab()
            return 'handled'
          }
          return 'deferred'
        }
        consume()
        if (activeTab) {
          closeActiveTab()
        } else if (!hasVisibleFloatingTabs) {
          onOpenChange(false)
        }
        return 'handled'
      }
      if (resolution.kind === 'index') {
        consume()
        activateTabNumberShortcut(resolution.index, FLOATING_TERMINAL_WORKTREE_ID)
        return 'handled'
      }
      if (resolution.action === 'tab.rename') {
        if (!activeTab) {
          return 'unmatched'
        }
        consume()
        requestTerminalTabRename(activeTab.id)
        return 'handled'
      }
      consume()
      if (resolution.action === 'floatingWorkspace.maximize') {
        toggleMaximized()
      } else {
        onOpenChange(false)
      }
      return 'handled'
    },
    [activeTab, closeActiveTab, hasVisibleFloatingTabs, onOpenChange, toggleMaximized]
  )

  const handleFloatingPanelShortcutAction = useCallback(
    (input: FloatingPanelShortcutInput, consume: () => void): FloatingShortcutOutcome => {
      const resolution = resolveFloatingPanelShortcut(input)
      return resolution === null
        ? 'unmatched'
        : applyFloatingPanelShortcut(resolution, input, consume)
    },
    [applyFloatingPanelShortcut, resolveFloatingPanelShortcut]
  )

  const floatingShortcutListenersRef = useRef({ handleFloatingPanelShortcutAction })
  useEffect(() => {
    floatingShortcutListenersRef.current = { handleFloatingPanelShortcutAction }
  }, [handleFloatingPanelShortcutAction])

  const handleShortcutSurfaceKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (!open || event.defaultPrevented || event.repeat) {
        return
      }
      const target = event.target
      if (
        !(target instanceof HTMLElement) ||
        (target !== panelRef.current &&
          target.closest(FLOATING_TERMINAL_SHORTCUT_SURFACE_SELECTOR) === null)
      ) {
        return
      }
      const nativeEvent = event.nativeEvent
      const resolution = resolveFloatingPanelShortcut(nativeEvent)
      if (resolution === null) {
        return
      }
      applyFloatingPanelShortcut(resolution, nativeEvent, () => event.preventDefault())
    },
    [applyFloatingPanelShortcut, open, panelRef, resolveFloatingPanelShortcut]
  )

  return { floatingShortcutListenersRef, handleShortcutSurfaceKeyDown }
}

export type FloatingTerminalPanelShortcuts = ReturnType<typeof useFloatingTerminalPanelShortcuts>
