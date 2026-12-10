import { useEffect } from 'react'
import { getShortcutPlatform } from '@/lib/shortcut-platform'
import { useAppStore } from '@/store'
import { terminalDialogIsOpen } from './useDashboardSnapshot'
import { keybindingMatchesAction } from '../../../../shared/keybindings/matching'

/** The pop-out has no Window menu or tab routing, so its close-tab chord closes the window. */
export function useDashboardPopoutCloseShortcut(): void {
  useEffect(() => {
    const platform = getShortcutPlatform()
    const onKeyDown = (event: KeyboardEvent): void => {
      // an open dialog owns this chord even before focus moves into it
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        !keybindingMatchesAction(
          'tab.close',
          event,
          platform,
          useAppStore.getState().keybindings
        ) ||
        terminalDialogIsOpen()
      ) {
        return
      }
      event.preventDefault()
      window.close()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])
}
