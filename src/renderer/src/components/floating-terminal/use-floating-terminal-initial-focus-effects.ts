import { useEffect, useRef } from 'react'
import { focusTerminalTabSurface } from '@/lib/focus-terminal-tab-surface'
import { useAppStore } from '@/store'
import { reportFloatingFocus } from './floating-terminal-focus-reporting'
import type { FloatingWorkspaceChromeModel } from './use-floating-workspace-chrome-model'
import type { FloatingTerminalPanelLocalState } from './use-floating-terminal-panel-local-state'

type FloatingTerminalInitialFocusInput = Pick<
  FloatingWorkspaceChromeModel,
  'activeTerminalId' | 'hasVisibleFloatingTabs'
> &
  Pick<FloatingTerminalPanelLocalState, 'panelRef'> & { open: boolean }

export function useFloatingTerminalInitialFocusEffects({
  activeTerminalId,
  hasVisibleFloatingTabs,
  panelRef,
  open
}: FloatingTerminalInitialFocusInput): void {
  const wasOpenRef = useRef(false)
  useEffect(() => {
    const opening = open && !wasOpenRef.current
    wasOpenRef.current = open
    if (!open) {
      return
    }
    if (!activeTerminalId) {
      // Later empty transitions are handled by the close command's scoped reclaim.
      if (opening && !hasVisibleFloatingTabs) {
        panelRef.current?.focus({ preventScroll: true })
      }
      return
    }
    const previousFocus = document.activeElement
    if (!opening && !panelRef.current?.contains(previousFocus)) {
      return
    }
    const leafId =
      useAppStore.getState().terminalLayoutsByTabId[activeTerminalId]?.activeLeafId ?? null
    focusTerminalTabSurface(activeTerminalId, leafId, {
      allowUnscopedFallback: false,
      // A different split can become focused on pointerdown before its menu opens.
      shouldFocus: () =>
        panelRef.current?.getAttribute('aria-hidden') === 'false' &&
        (document.activeElement === previousFocus ||
          panelRef.current.contains(document.activeElement)) &&
        !document.activeElement?.closest(
          '[aria-haspopup][aria-expanded="true"],[data-slot="dropdown-menu-content"]'
        ),
      onImeRefocusSkipped: (active) => reportFloatingFocus(active),
      refreshImeContext: true
    })
  }, [activeTerminalId, hasVisibleFloatingTabs, open, panelRef])
}
