import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { getShortcutPlatform } from '@/hooks/useShortcutLabel'
import { redactKagiSessionToken } from '../../../../../shared/browser-url'
import type { BrowserPageContextMenuState } from '../describe-page/browser-page-types'
import type { BrowserPageContextMenuActions } from '../assemble-chrome/browser-page-context-menu-items'
import { BrowserPageContextMenuSurface } from '../assemble-chrome/browser-page-context-menu-surface'
import { isRemoteBrowserPageMissingError } from './remote-browser-stream-errors'
import type { RemoteBrowserStreamLifecycle } from './remote-browser-stream-lifecycle'
import type { RemoteBrowserOperationToken } from './remote-browser-stream-tokens'
import type { RunRemoteBrowserEditCommand } from './use-remote-browser-page-keyboard'
import {
  remoteBrowserPageMenuActions,
  type RemoteBrowserHostMenuActions
} from './remote-browser-page-menu-actions'
import {
  buildRemoteContextMenuExpression,
  readRemoteContextMenuResult,
  type RemoteBrowserPaneNotice,
  type RemoteBrowserRuntimeTarget
} from './remote-browser-page-input-model'

type RemoteBrowserContextMenuState = BrowserPageContextMenuState & {
  requestId?: string
  history?: { canGoBack: boolean; canGoForward: boolean }
}

export function useRemoteBrowserPageContextMenu({
  busy,
  pagePointerOwned,
  browserTabUrl,
  imageRef,
  keyboardProxyRef,
  runtimeTarget,
  lifecycle,
  runtimeWorktree,
  getRemoteImagePoint,
  enqueueRemoteInput,
  createRemoteOperationToken,
  isCurrentRemoteOperationToken,
  closeMissingRemotePage,
  mountedRef,
  setPaneNotice
}: {
  busy: boolean
  pagePointerOwned: boolean
  browserTabUrl: string
  imageRef: React.RefObject<HTMLImageElement | null>
  keyboardProxyRef: React.RefObject<HTMLTextAreaElement | null>
  runtimeTarget: () => RemoteBrowserRuntimeTarget | null
  lifecycle: RemoteBrowserStreamLifecycle
  runtimeWorktree: string
  getRemoteImagePoint: (event: {
    clientX: number
    clientY: number
  }) => { x: number; y: number } | null
  enqueueRemoteInput: (operation: () => Promise<void>) => Promise<void>
  createRemoteOperationToken: (remotePageId?: string | null) => RemoteBrowserOperationToken | null
  isCurrentRemoteOperationToken: (token: RemoteBrowserOperationToken) => boolean
  closeMissingRemotePage: (remotePageId?: string | null) => void
  mountedRef: React.RefObject<boolean>
  setPaneNotice: (notice: RemoteBrowserPaneNotice | null) => void
}): {
  contextMenu: RemoteBrowserContextMenuState | null
  dismissContextMenu: () => void
  hostActions: RemoteBrowserHostMenuActions
  handleRemoteContextMenu: (event: React.MouseEvent<HTMLImageElement>) => void
} {
  const [contextMenu, setContextMenu] = useState<RemoteBrowserContextMenuState | null>(null)
  const pendingProbe = useRef<RemoteBrowserContextMenuState | null>(null)
  const dismissContextMenu = useCallback((): void => {
    pendingProbe.current = null
    setContextMenu(null)
    const keyboardTarget = keyboardProxyRef.current ?? imageRef.current
    keyboardTarget?.focus({ preventScroll: true })
  }, [imageRef, keyboardProxyRef])
  const hostContextMenus = lifecycle.hostContextMenus
  const mayOpenMenu = useEffectEvent(() => !busy && !pagePointerOwned && mountedRef.current)
  const clearNotice = useEffectEvent(() => setPaneNotice(null))

  useEffect(() => {
    hostContextMenus.setListener((report) => {
      pendingProbe.current = null
      if (!report) {
        setContextMenu(null)
        return
      }
      if (!mayOpenMenu()) {
        return
      }
      const { menu, requestId, clientX, clientY } = report
      clearNotice()
      setContextMenu({
        ...menu,
        x: clientX,
        y: clientY,
        pagePoint: { x: menu.x, y: menu.y },
        requestId,
        history: { canGoBack: menu.canGoBack, canGoForward: menu.canGoForward }
      })
    })
    return () => hostContextMenus.setListener(null)
  }, [hostContextMenus])

  useEffect(() => {
    if (busy || pagePointerOwned) {
      pendingProbe.current = null
      setContextMenu(null)
      hostContextMenus.clearPress()
    }
  }, [busy, hostContextMenus, pagePointerOwned])

  useEffect(() => {
    pendingProbe.current = null
    setContextMenu(null)
  }, [browserTabUrl])

  const handleRemoteContextMenu = (event: React.MouseEvent<HTMLImageElement>): void => {
    event.preventDefault()
    if (busy || pagePointerOwned) {
      return
    }
    const pointerGesture =
      event.button === 2 || (event.ctrlKey && getShortcutPlatform() === 'darwin')
    if (hostContextMenus.supported && pointerGesture) {
      // A canceled page contextmenu event shows only whatever the page itself drew.
      return
    }
    const target = runtimeTarget()
    const pageId = lifecycle.tokens.remotePage
    const token = pageId ? createRemoteOperationToken(pageId) : null
    const point = getRemoteImagePoint(event)
    if (!target || !pageId || !token || !point) {
      return
    }
    setPaneNotice(null)
    const menu: RemoteBrowserContextMenuState = {
      x: event.clientX,
      y: event.clientY,
      pagePoint: point,
      linkUrl: null,
      pageUrl: redactKagiSessionToken(browserTabUrl || 'about:blank'),
      selectionText: '',
      editable: null,
      image: null
    }
    pendingProbe.current = menu
    setContextMenu(menu)
    void enqueueRemoteInput(async () => {
      if (pendingProbe.current !== menu || !isCurrentRemoteOperationToken(token)) {
        return
      }
      try {
        const result = await callRuntimeRpc(
          target,
          'browser.eval',
          {
            worktree: runtimeWorktree,
            page: pageId,
            expression: buildRemoteContextMenuExpression(point.x, point.y)
          },
          { timeoutMs: 15_000, suppressFeatureInteraction: true }
        )
        const parsed = readRemoteContextMenuResult(result)
        if (parsed && pendingProbe.current === menu && isCurrentRemoteOperationToken(token)) {
          setContextMenu((current) => (current === menu ? { ...current, ...parsed } : current))
        }
      } catch (error) {
        if (isCurrentRemoteOperationToken(token) && isRemoteBrowserPageMissingError(error)) {
          closeMissingRemotePage(pageId)
        }
      }
    })
  }

  const hostActions = remoteBrowserPageMenuActions({
    requestId: contextMenu?.requestId,
    hasImage: Boolean(contextMenu?.image),
    runtimeTarget,
    remotePageId: lifecycle.tokens.remotePage,
    runtimeWorktree,
    enqueueRemoteInput,
    createRemoteOperationToken,
    isCurrentRemoteOperationToken,
    closeMissingRemotePage,
    setPaneNotice
  })

  return { contextMenu, dismissContextMenu, hostActions, handleRemoteContextMenu }
}

export function RemoteBrowserPageContextMenu({
  contextMenu,
  onDismiss,
  history,
  actions
}: {
  contextMenu: RemoteBrowserContextMenuState
  onDismiss: () => void
  history: { canGoBack: boolean; canGoForward: boolean }
  actions: Omit<BrowserPageContextMenuActions, 'edit'> & { edit: RunRemoteBrowserEditCommand }
}): React.JSX.Element {
  return (
    <BrowserPageContextMenuSurface
      testId="remote-browser-context-menu"
      menu={contextMenu}
      {...(contextMenu.history ?? history)}
      actions={{ ...actions, edit: (command) => actions.edit(command, contextMenu.requestId) }}
      onClose={onDismiss}
    />
  )
}
