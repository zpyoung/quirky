import { discardBrowserPopupContents } from './browser-popup-native-window'
import { openPopupWithOriginBar, type PopupChildWindowOptions } from './popup-origin-bar-window'

export function popupChildOpener(options: PopupChildWindowOptions): Electron.WebFrameMain | null {
  return (options.nativeWindow?.webContents ?? options.webContents)?.opener ?? null
}

export function discardPopupChildWindow(
  options: PopupChildWindowOptions,
  url: string
): Electron.WebContents {
  if (options.webContents && !options.nativeWindow) {
    discardBrowserPopupContents(options.webContents)
    return options.webContents
  }
  return openPopupWithOriginBar({ ...options, show: false }, url, () => false).contentWebContents
}
