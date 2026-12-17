import { BrowserWindow, webContents } from 'electron'
import { translateMain } from '../i18n/main-i18n'
import { canResetLocalModulesFromMenu, resetLocalModulesFromMenu } from '../local-modules/mode'

/** View > Reload, Force Reload and Toggle Developer Tools, which act on what has focus. */
export function createAppMenuReloadAndDevToolsItems(options: {
  forceReloadShortcutLabel: string
  onBeforeReload?: (options: { ignoreCache: boolean; webContentsId: number }) => void
  /** False when the focused contents belong to no managed browser page. */
  toggleFocusedPageDevTools?: (
    focused: Electron.WebContents,
    window: Electron.BrowserWindow | null
  ) => boolean
}): Electron.MenuItemConstructorOptions[] {
  const reloadFocusedWindow = (ignoreCache: boolean): void => {
    const webContents = BrowserWindow.getFocusedWindow()?.webContents
    if (!webContents) {
      return
    }

    options.onBeforeReload?.({ ignoreCache, webContentsId: webContents.id })

    if (ignoreCache) {
      webContents.reloadIgnoringCache()
      return
    }

    webContents.reload()
  }

  const items: Electron.MenuItemConstructorOptions[] = [
    {
      label: translateMain('menu.reload', 'Reload'),
      click: () => reloadFocusedWindow(false)
    },
    {
      label: `${translateMain('menu.forceReload', 'Force Reload')}\t${options.forceReloadShortcutLabel}`,
      click: () => reloadFocusedWindow(true)
    },
    {
      // Why not role 'toggleDevTools': it always toggles Quirky's own DevTools, even while a
      // browser page or its DevTools has focus, where Chrome would toggle the page's.
      label: translateMain('menu.toggleDevTools', 'Toggle Developer Tools'),
      // Same accelerator Electron gives the role.
      accelerator: 'Alt+Command+I',
      click: (_item, window) => {
        const focused = webContents.getFocusedWebContents()
        const invokingWindow =
          window instanceof BrowserWindow ? window : BrowserWindow.getFocusedWindow()
        if (focused && options.toggleFocusedPageDevTools?.(focused, invokingWindow)) {
          return
        }
        BrowserWindow.getFocusedWindow()?.webContents.toggleDevTools()
      }
    }
  ]
  if (canResetLocalModulesFromMenu()) {
    items.push({
      id: 'reset-local-modules',
      label: translateMain('menu.resetLocalModules', 'Reset Local Modules…'),
      click: resetLocalModulesFromMenu
    })
  }
  return items
}
