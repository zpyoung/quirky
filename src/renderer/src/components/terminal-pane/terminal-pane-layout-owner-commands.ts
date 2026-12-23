import { sendLayoutCommandToOwner } from '@/runtime/layout-owner-command'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { layoutFramesFlowing } from '@/runtime/layout-frame-position'

/** Equalizes a tab's panes, then `then` runs (focus); main equalizes. */
export function equalizeTerminalPanes(
  pane: { worktreeId: string; tabId: string; getManager: () => PaneManager | null },
  then: (manager: PaneManager) => void
): void {
  const equalize = (): void => {
    const manager = pane.getManager()
    if (manager) {
      manager.equalizePaneSizes()
      then(manager)
    }
  }
  // Main equalizes the tab; the window takes the sizes from main's frame.
  if (
    sendLayoutCommandToOwner(
      pane.worktreeId,
      { type: 'equalizePanes', tabId: pane.tabId },
      {
        // No frame is coming (the stream is down): the window equalizes itself, as main did.
        apply: () => {
          const manager = pane.getManager()
          if (!layoutFramesFlowing()) {
            equalize()
          } else if (manager) {
            then(manager)
          }
        },
        asToday: equalize
      }
    )
  ) {
    return
  }
  equalize()
}
