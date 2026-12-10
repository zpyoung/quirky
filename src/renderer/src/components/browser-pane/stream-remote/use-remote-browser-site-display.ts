import { useCallback, useEffect, useRef, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { useAppStore } from '@/store'
import {
  BROWSER_PAGE_ZOOM_RUNTIME_CAPABILITY,
  BROWSER_SITE_DISPLAY_RUNTIME_CAPABILITY
} from '../../../../../shared/browser-runtime-capabilities'
import type { BrowserPageZoomDirection } from '../../../../../shared/browser-page-zoom'
import type {
  BrowserPageSiteDisplay,
  BrowserSiteColorScheme
} from '../../../../../shared/browser-site-display'
import { addBrowserPageZoomEventListener } from '../host-guest/browser-page-zoom'
import { useBrowserPageZoomFeedback } from '../host-guest/use-browser-page-zoom-feedback'
import type { RemoteBrowserStreamLifecycle } from './remote-browser-stream-lifecycle'
import type {
  RemoteBrowserOperationToken,
  RemoteBrowserViewportSize
} from './remote-browser-stream-tokens'
import type {
  RemoteBrowserPaneNotice,
  RemoteBrowserRuntimeTarget
} from './remote-browser-page-input-model'

type SiteDisplayCommand =
  | { method: 'browser.siteDisplay' }
  | { method: 'browser.zoom'; direction: BrowserPageZoomDirection }
  | { method: 'browser.setSiteColorScheme'; colorScheme: BrowserSiteColorScheme | null }

export function useRemoteBrowserSiteDisplay({
  browserPageId,
  url,
  runtimeEnvironmentId,
  streaming,
  runtimeTarget,
  runtimeWorktree,
  lifecycle,
  createRemoteOperationToken,
  isCurrentRemoteOperationToken,
  remoteCssViewportSizeRef,
  enqueueRemoteInput,
  setPaneNotice
}: {
  browserPageId: string
  url: string
  runtimeEnvironmentId: string
  streaming: boolean
  runtimeTarget: () => RemoteBrowserRuntimeTarget | null
  runtimeWorktree: string
  lifecycle: RemoteBrowserStreamLifecycle
  createRemoteOperationToken: (id: string) => RemoteBrowserOperationToken | null
  isCurrentRemoteOperationToken: (token: RemoteBrowserOperationToken) => boolean
  remoteCssViewportSizeRef: React.MutableRefObject<RemoteBrowserViewportSize | null>
  enqueueRemoteInput: (operation: () => Promise<void>) => Promise<void>
  setPaneNotice: (notice: RemoteBrowserPaneNotice | null) => void
}) {
  const supportsZoom = useAppStore(
    (state) =>
      state.runtimeStatusByEnvironmentId
        .get(runtimeEnvironmentId)
        ?.status?.capabilities?.includes(BROWSER_PAGE_ZOOM_RUNTIME_CAPABILITY) ?? false
  )
  const supportsSiteDisplay = useAppStore(
    (state) =>
      state.runtimeStatusByEnvironmentId
        .get(runtimeEnvironmentId)
        ?.status?.capabilities?.includes(BROWSER_SITE_DISPLAY_RUNTIME_CAPABILITY) ?? false
  )
  const [snapshot, setSnapshot] = useState<{
    url: string
    display: BrowserPageSiteDisplay | null
  } | null>(null)
  const selection = useRef(0)
  const wheelInFlight = useRef(false)
  const { feedbackBadgeRef, showBrowserZoomFeedback } = useBrowserPageZoomFeedback()

  const send = useCallback(
    async ({ method, ...params }: SiteDisplayCommand): Promise<void> => {
      const target = runtimeTarget()
      const page = lifecycle.tokens.remotePage
      const token = page ? createRemoteOperationToken(page) : null
      if (!target || !page || !token || !isCurrentRemoteOperationToken(token)) {
        return
      }
      const request = ++selection.current
      try {
        const display = await callRuntimeRpc<BrowserPageSiteDisplay | null>(
          target,
          method,
          { ...params, worktree: runtimeWorktree, page },
          { timeoutMs: 10_000, suppressFeatureInteraction: true }
        )
        if (!isCurrentRemoteOperationToken(token) || request !== selection.current) {
          return
        }
        setSnapshot({ url, display })
        if (method === 'browser.zoom' && display?.site) {
          remoteCssViewportSizeRef.current = null
          showBrowserZoomFeedback(display.zoomLevel)
        }
      } catch (error) {
        if (method !== 'browser.siteDisplay' && isCurrentRemoteOperationToken(token)) {
          setPaneNotice({
            kind: 'consequence',
            text:
              error instanceof Error ? error.message : 'Could not change the remote page display.'
          })
        }
      }
    },
    [
      createRemoteOperationToken,
      isCurrentRemoteOperationToken,
      lifecycle,
      remoteCssViewportSizeRef,
      runtimeTarget,
      runtimeWorktree,
      setPaneNotice,
      showBrowserZoomFeedback,
      url
    ]
  )

  useEffect(() => {
    if (supportsSiteDisplay && streaming) {
      void send({ method: 'browser.siteDisplay' })
    }
  }, [send, streaming, supportsSiteDisplay])

  const zoom = useCallback(
    (direction: BrowserPageZoomDirection, source?: 'wheel'): void => {
      if (source === 'wheel' && wheelInFlight.current) {
        return
      }
      if (source === 'wheel') {
        wheelInFlight.current = true
      }
      void enqueueRemoteInput(() => send({ method: 'browser.zoom', direction })).finally(() => {
        if (source === 'wheel') {
          wheelInFlight.current = false
        }
      })
    },
    [enqueueRemoteInput, send]
  )

  const setColorScheme = (colorScheme: BrowserSiteColorScheme | null): void => {
    void enqueueRemoteInput(() => send({ method: 'browser.setSiteColorScheme', colorScheme }))
  }

  useEffect(() => {
    if (supportsZoom && streaming) {
      return addBrowserPageZoomEventListener((command) => {
        if (command.browserPageId === browserPageId) {
          zoom(command.direction)
        }
      })
    }
    return undefined
  }, [browserPageId, streaming, supportsZoom, zoom])

  return {
    feedbackBadgeRef,
    display: snapshot?.url === url ? snapshot.display : null,
    zoom: supportsZoom && streaming ? zoom : null,
    setColorScheme: supportsSiteDisplay && streaming ? setColorScheme : null
  }
}
