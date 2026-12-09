import { useCallback, useEffect, useState, type MutableRefObject } from 'react'
import { windowDipToCssPx } from '@/lib/ui-zoom'
import { openUrlInTabBesideBrowserPage } from '@/lib/browser-page-tab-opening'
import { openPageInSystemBrowser } from '../describe-page/open-page-in-system-browser'
import type { BrowserPageContextMenuState } from '../describe-page/browser-page-types'
import { BrowserPageContextMenuSurface } from './browser-page-context-menu-surface'

export function BrowserPageContextMenu({
  browserPageId,
  worktreeId,
  canGoBack,
  canGoForward,
  webviewRef,
  onReload
}: {
  browserPageId: string
  worktreeId: string
  canGoBack: boolean
  canGoForward: boolean
  webviewRef: MutableRefObject<Electron.WebviewTag | null>
  onReload: () => void
}): React.JSX.Element | null {
  const [contextMenu, setContextMenu] = useState<BrowserPageContextMenuState | null>(null)

  useEffect(() => {
    return window.api.browser.onContextMenuRequested((event) => {
      if (event.browserPageId !== browserPageId) {
        return
      }
      // Screen coordinates avoid guest/renderer zoom and DPI mismatches.
      const x = Math.round(windowDipToCssPx(event.screenX - window.screenX))
      const y = Math.round(windowDipToCssPx(event.screenY - window.screenY))
      setContextMenu({
        x,
        y,
        pagePoint: { x: event.x, y: event.y },
        linkUrl: event.linkUrl,
        pageUrl: event.pageUrl,
        selectionText: event.selectionText ?? '',
        editable: event.editable,
        image: event.image
      })
    })
  }, [browserPageId])

  useEffect(() => {
    return window.api.browser.onContextMenuDismissed((event) => {
      if (event.browserPageId === browserPageId) {
        setContextMenu(null)
      }
    })
  }, [browserPageId])

  const closeMenu = useCallback((): void => {
    setContextMenu(null)
    try {
      webviewRef.current?.focus()
    } catch {
      // The guest can be destroyed while its renderer-owned menu is open.
    }
  }, [webviewRef])

  if (!contextMenu) {
    return null
  }

  return (
    <BrowserPageContextMenuSurface
      testId="browser-context-menu"
      menu={contextMenu}
      canGoBack={canGoBack}
      canGoForward={canGoForward}
      onClose={closeMenu}
      actions={{
        edit: (command) => webviewRef.current?.[command](),
        replaceMisspelling: (word) => webviewRef.current?.replaceMisspelling(word),
        addWordToDictionary: (word) =>
          void window.api.browser.addWordToDictionary({ browserPageId, word }),
        openInNewTab: (url, activate) =>
          openUrlInTabBesideBrowserPage({ sourcePageId: browserPageId, worktreeId, url, activate }),
        openExternal: (url) => openPageInSystemBrowser(url, { worktreeId }),
        saveImage: (url) => webviewRef.current?.downloadURL(url),
        copyImage: () =>
          void window.api.browser.copyImageAt({ browserPageId, point: contextMenu.pagePoint }),
        inspect: () =>
          void window.api.browser.openDevTools({ browserPageId, inspectAt: contextMenu.pagePoint }),
        goBack: () => webviewRef.current?.goBack(),
        goForward: () => webviewRef.current?.goForward(),
        reload: onReload
      }}
    />
  )
}
