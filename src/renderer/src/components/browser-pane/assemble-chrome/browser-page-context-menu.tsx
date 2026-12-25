import { useCallback, useEffect, useState, type KeyboardEvent, type MutableRefObject } from 'react'
import { windowDipToCssPx } from '@/lib/ui-zoom'
import { openUrlInTabBesideBrowserPage } from '@/lib/browser-page-tab-opening'
import { captureWorkspaceId, offerCapture, useCaptureReviewers } from '@/lib/plugin-capture-offer'
import { openPageInSystemBrowser } from '../describe-page/open-page-in-system-browser'
import type { BrowserPageContextMenuState } from '../describe-page/browser-page-types'
import { BrowserPageContextMenuSurface } from './browser-page-context-menu-surface'
import { BROWSER_PAGE_MENU_ITEM_CLASS } from './browser-page-context-menu-items'
import { BrowserPageExtensionMenuRows } from './browser-page-extension-menu-rows'
import type { BrowserExtensionGuestMenuRow } from '../../../../../shared/browser-guest-events'

type OpenPageMenu = BrowserPageContextMenuState & {
  extensionLevels: BrowserExtensionGuestMenuRow[][]
}

function handleExtensionMenuKeyDown(event: KeyboardEvent<HTMLDivElement>, back?: () => void): void {
  const active = event.target
  if (!(active instanceof HTMLButtonElement)) {
    return
  }
  if (event.key === 'ArrowRight' && active.getAttribute('aria-haspopup') === 'menu') {
    event.preventDefault()
    event.stopPropagation()
    active.click()
    return
  }
  if (event.key === 'ArrowLeft' && back) {
    event.preventDefault()
    event.stopPropagation()
    back()
    return
  }
  const { key } = event
  if (key !== 'ArrowDown' && key !== 'ArrowUp' && key !== 'Home' && key !== 'End') {
    return
  }
  // The shared surface's ordinary menu traversal does not include checkbox and radio rows.
  const menu = active.closest('[role="menu"]')
  if (!menu) {
    return
  }
  const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]:enabled'))
  const index = items.indexOf(active)
  if (index === -1) {
    return
  }
  const next =
    key === 'Home'
      ? 0
      : key === 'End'
        ? items.length - 1
        : (index + (key === 'ArrowDown' ? 1 : items.length - 1)) % items.length
  event.preventDefault()
  event.stopPropagation()
  items[next]?.focus()
}

export function BrowserPageContextMenu({
  browserPageId,
  pageTitle,
  worktreeId,
  canGoBack,
  canGoForward,
  webviewRef,
  onReload
}: {
  browserPageId: string
  pageTitle: string
  worktreeId: string
  canGoBack: boolean
  canGoForward: boolean
  webviewRef: MutableRefObject<Electron.WebviewTag | null>
  onReload: () => void
}): React.JSX.Element | null {
  const [contextMenu, setContextMenu] = useState<OpenPageMenu | null>(null)
  const reviewers = useCaptureReviewers()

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
        image: event.image,
        extensionMenu: event.extensionMenu,
        extensionLevels: []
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

  const { extensionMenu, extensionLevels } = contextMenu
  const depth = extensionLevels.length
  const back =
    depth > 0
      ? () => setContextMenu({ ...contextMenu, extensionLevels: extensionLevels.slice(0, -1) })
      : undefined
  const surface = (
    <BrowserPageContextMenuSurface
      testId="browser-context-menu"
      menu={contextMenu}
      canGoBack={canGoBack}
      canGoForward={canGoForward}
      onClose={closeMenu}
      extensionItems={
        extensionMenu
          ? {
              submenu: depth > 0,
              content: (
                <BrowserPageExtensionMenuRows
                  key={depth}
                  rows={extensionLevels.at(-1) ?? extensionMenu.rows}
                  itemClass={BROWSER_PAGE_MENU_ITEM_CLASS}
                  back={back}
                  open={(rows) =>
                    setContextMenu({ ...contextMenu, extensionLevels: [...extensionLevels, rows] })
                  }
                  select={(command) => {
                    void window.api.browser
                      .selectExtensionContextMenuItem?.({
                        browserPageId,
                        id: extensionMenu.id,
                        command
                      })
                      .catch(() => {})
                    closeMenu()
                  }}
                />
              )
            }
          : undefined
      }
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
        reload: onReload,
        captures: reviewers.map((reviewer) => ({
          label: reviewer.title,
          run: (url, text) =>
            offerCapture(reviewer, {
              title: pageTitle,
              workspaceId: captureWorkspaceId(worktreeId),
              source: { kind: 'page', url },
              ...(text ? { text } : {})
            })
        }))
      }}
    />
  )
  return extensionMenu ? (
    <div className="contents" onKeyDownCapture={(event) => handleExtensionMenuKeyDown(event, back)}>
      {surface}
    </div>
  ) : (
    surface
  )
}
