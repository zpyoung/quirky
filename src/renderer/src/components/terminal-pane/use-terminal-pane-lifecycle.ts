import { useEffect } from 'react'
import {
  terminalUsesAppThemeBackground,
  useAppThemeBackgroundStore
} from '@/lib/app-theme-background'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import type { IDisposable } from '@xterm/xterm'
import { normalizeDesktopTerminalScrollbackRows } from '../../../../shared/terminal-scrollback-policy'
import { applyTerminalAppearance } from './terminal-appearance'
import { installMouseHideWhileTyping } from './mouse-hide-while-typing'
import {
  applyTerminalScrollbackRowsToMountedPanes,
  getPreviousVisibleForTerminalPane,
  isTerminalPaneVisibilityResume
} from './terminal-pane-lifecycle-primitives'
import {
  reconcileMissingSessions,
  type ReconcilableBinding
} from './terminal-dead-session-reconcile'
import type { UseTerminalPaneLifecycleDeps } from './terminal-pane-lifecycle-types'
import { useTerminalPaneMountLifecycle } from './use-terminal-pane-mount-lifecycle'
import { useTerminalPaneLifecycleRefs } from './use-terminal-pane-lifecycle-refs'
import { listenForHibernatedAgentWake } from './hibernated-agent-wake-listener'

/** Coordinates mount, visibility, and live appearance effects for terminal panes. */
export function useTerminalPaneLifecycle(deps: UseTerminalPaneLifecycleDeps): PaneManager | null {
  const refs = useTerminalPaneLifecycleRefs()
  const manager = useTerminalPaneMountLifecycle(deps, refs)
  const appThemeBackgroundActive = useAppThemeBackgroundStore((state) => state.active)

  const terminalScrollbackRows = normalizeDesktopTerminalScrollbackRows(
    deps.settings?.terminalScrollbackRows
  )
  const systemPrefersDarkRef = refs.systemPrefersDarkRef
  systemPrefersDarkRef.current = deps.systemPrefersDark

  useEffect(
    () =>
      listenForHibernatedAgentWake(deps.worktreeId, () => deps.panePtyBindingsRef.current.values()),
    [deps.worktreeId, deps.panePtyBindingsRef]
  )

  useEffect(() => {
    const previousIsVisible = getPreviousVisibleForTerminalPane({
      previous: refs.previousVisibleForReconcileRef.current,
      tabId: deps.tabId,
      cwd: deps.cwd
    })
    refs.previousVisibleForReconcileRef.current = {
      tabId: deps.tabId,
      cwd: deps.cwd,
      isVisible: deps.isVisible
    }
    deps.isVisibleRef.current = deps.isVisible
    if (!manager) {
      return
    }
    const resumedFromHidden = isTerminalPaneVisibilityResume({
      previousIsVisible,
      isVisible: deps.isVisible
    })
    for (const panePtyBinding of deps.panePtyBindingsRef.current.values()) {
      const binding = panePtyBinding as IDisposableWithVisibility
      binding.syncProcessTracking?.()
      if (resumedFromHidden) {
        binding.noteVisibilityResume?.()
      }
    }
    if (resumedFromHidden && typeof window.api.pty.hasPty === 'function') {
      reconcileMissingSessions({
        bindings: deps.panePtyBindingsRef.current.values() as Iterable<ReconcilableBinding>,
        hasPty: window.api.pty.hasPty
      })
    }
  }, [
    deps.cwd,
    deps.isVisible,
    deps.isVisibleRef,
    deps.panePtyBindingsRef,
    manager,
    deps.tabId,
    refs.previousVisibleForReconcileRef
  ])

  useEffect(() => {
    if (!deps.isActive || !deps.isVisible || typeof window === 'undefined') {
      return
    }
    const onWindowFocus = (): void => {
      const activePane = deps.managerRef.current?.getActivePane()
      if (!activePane) {
        return
      }
      const binding = deps.panePtyBindingsRef.current.get(activePane.id) as
        | (IDisposable & { sampleForegroundAgentOnFocus?: () => void })
        | undefined
      binding?.sampleForegroundAgentOnFocus?.()
    }
    window.addEventListener('focus', onWindowFocus)
    return () => window.removeEventListener('focus', onWindowFocus)
  }, [deps.isActive, deps.isVisible, deps.managerRef, deps.panePtyBindingsRef])

  useEffect(() => {
    const currentManager = manager
    const currentSettings = deps.settingsRef.current
    if (!currentManager || !deps.settings || !currentSettings) {
      return
    }
    applyTerminalAppearance(
      currentManager,
      currentSettings,
      systemPrefersDarkRef.current,
      deps.paneTransportsRef.current,
      deps.effectiveMacOptionAsAltRef.current,
      deps.paneMode2031Ref.current,
      deps.paneLastThemeModeRef.current,
      appThemeBackgroundActive && terminalUsesAppThemeBackground(deps.containerRef.current)
    )
  }, [
    appThemeBackgroundActive,
    deps.containerRef,
    deps.settings,
    deps.systemPrefersDark,
    deps.effectiveMacOptionAsAlt,
    manager,
    deps.settingsRef,
    deps.paneTransportsRef,
    deps.effectiveMacOptionAsAltRef,
    deps.paneMode2031Ref,
    deps.paneLastThemeModeRef,
    systemPrefersDarkRef
  ])

  useEffect(() => {
    manager?.setTerminalGpuAcceleration(deps.settings?.terminalGpuAcceleration ?? 'auto')
  }, [deps.settings?.terminalGpuAcceleration, manager])

  useEffect(() => {
    if (!manager) {
      return
    }
    applyTerminalScrollbackRowsToMountedPanes(manager, terminalScrollbackRows)
  }, [manager, terminalScrollbackRows])

  useEffect(() => {
    if (!manager) {
      return
    }
    const hide = deps.settings?.terminalMouseHideWhileTyping ?? false
    for (const pane of manager.getPanes()) {
      const existing = refs.mouseHideDisposablesRef.current.get(pane.id)
      if (hide && !existing) {
        refs.mouseHideDisposablesRef.current.set(
          pane.id,
          installMouseHideWhileTyping(pane.terminal, pane.container)
        )
      } else if (!hide && existing) {
        existing.dispose()
        refs.mouseHideDisposablesRef.current.delete(pane.id)
      }
    }
  }, [deps.settings?.terminalMouseHideWhileTyping, manager, refs.mouseHideDisposablesRef])
  return manager
}

type IDisposableWithVisibility = IDisposable & {
  syncProcessTracking?: () => void
  noteVisibilityResume?: () => void
}
