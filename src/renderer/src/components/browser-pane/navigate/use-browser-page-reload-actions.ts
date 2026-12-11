import { useCallback, useMemo, useRef, useState, type MutableRefObject } from 'react'
import { useShortcutLabel } from '@/hooks/useShortcutLabel'
import { translate } from '@/i18n/i18n'
import type { BrowserPage as BrowserPageState } from '../../../../../shared/browser-workspace-types'
import {
  type BrowserReloadTrigger,
  type BrowserReloadButtonLabelKind,
  reloadBrowserPageWebview,
  resolveBrowserReloadButtonLabelKind,
  resolveBrowserReloadIntent
} from './browser-reload-action'
import { retryBrowserTabLoad } from '../describe-page/browser-page-url-display'
import type { BrowserTabPageState } from '../describe-page/browser-page-types'

export type BrowserPageReloadActions = {
  reloadWebviewOrRecoverGuest: (ignoreCache: boolean) => void
  runReloadTrigger: (trigger: BrowserReloadTrigger) => void
  reloadButtonLabel: string
  reloadButtonLabelKind: BrowserReloadButtonLabelKind
  reloadMenuOpen: boolean
  setReloadMenuOpen: React.Dispatch<React.SetStateAction<boolean>>
  reloadShortcut: string
  hardReloadShortcut: string
}

export function useBrowserPageReloadActions({
  browserTab,
  webviewRef,
  retryGuestRecoveryRef,
  onUpdatePageStateRef
}: {
  browserTab: BrowserPageState
  webviewRef: MutableRefObject<Electron.WebviewTag | null>
  retryGuestRecoveryRef: MutableRefObject<() => void>
  onUpdatePageStateRef: MutableRefObject<(tabId: string, updates: BrowserTabPageState) => void>
}): BrowserPageReloadActions {
  const reloadShortcut = useShortcutLabel('browser.reload')
  const hardReloadShortcut = useShortcutLabel('browser.hardReload')
  const [reloadMenuOpen, setReloadMenuOpen] = useState(false)
  const reloadState = useMemo(
    () => ({ loading: browserTab.loading, loadErrorCode: browserTab.loadError?.code ?? null }),
    [browserTab.loading, browserTab.loadError]
  )
  const browserTabRef = useRef(browserTab)
  browserTabRef.current = browserTab
  // Stable so shortcut listeners don't re-register on every page-state update.
  const reloadWebviewOrRecoverGuest = useCallback(
    (ignoreCache: boolean) => {
      const webview = webviewRef.current
      if (!webview) {
        retryGuestRecoveryRef.current()
        return
      }
      const result = reloadBrowserPageWebview(webview, { ignoreCache })
      if (result === 'not-ready') {
        return
      }
      if (result === 'nothing-to-reload') {
        retryBrowserTabLoad(webview, browserTabRef.current, onUpdatePageStateRef.current)
        return
      }
      onUpdatePageStateRef.current(browserTabRef.current.id, { loading: true })
      if (result === 'guest-missing') {
        // Reload cannot revive a destroyed guest — recreate it instead.
        retryGuestRecoveryRef.current()
      }
    },
    [onUpdatePageStateRef, retryGuestRecoveryRef, webviewRef]
  )
  const runReloadTrigger = useCallback(
    (trigger: BrowserReloadTrigger) => {
      const webview = webviewRef.current
      if (!webview) {
        if (resolveBrowserReloadIntent(trigger, reloadState) !== 'stop') {
          retryGuestRecoveryRef.current()
        }
        return
      }
      switch (resolveBrowserReloadIntent(trigger, reloadState)) {
        case 'stop':
          webview.stop()
          break
        case 'retry-guest-recovery':
          onUpdatePageStateRef.current(browserTab.id, { loading: true })
          retryGuestRecoveryRef.current()
          break
        case 'retry-load':
          retryBrowserTabLoad(webview, browserTab, onUpdatePageStateRef.current)
          break
        case 'hard-reload':
          reloadWebviewOrRecoverGuest(true)
          break
        case 'reload':
          reloadWebviewOrRecoverGuest(false)
          break
      }
    },
    [
      browserTab,
      onUpdatePageStateRef,
      reloadState,
      reloadWebviewOrRecoverGuest,
      retryGuestRecoveryRef,
      webviewRef
    ]
  )

  // Keep the accessible name honest: the same button is Stop mid-load and Retry after a failure.
  const reloadButtonLabelKind = resolveBrowserReloadButtonLabelKind(reloadState)
  const reloadButtonLabel =
    reloadButtonLabelKind === 'stop'
      ? translate('auto.components.browser.pane.BrowserPane.b7e4d9c1a2', 'Stop')
      : reloadButtonLabelKind === 'retry'
        ? translate('auto.components.browser.pane.BrowserPane.781d6459ad', 'Retry')
        : translate('auto.components.browser.pane.BrowserPane.0e080d820e', 'Reload')

  return {
    reloadWebviewOrRecoverGuest,
    runReloadTrigger,
    reloadButtonLabel,
    reloadButtonLabelKind,
    reloadMenuOpen,
    setReloadMenuOpen,
    reloadShortcut,
    hardReloadShortcut
  }
}
