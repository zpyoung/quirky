import type { MutableRefObject } from 'react'
import type {
  BrowserExtractHoverResult,
  BrowserGrabPayload
} from '../../../../../shared/browser-grab-types'
import { formatGrabPayloadAsText } from './GrabConfirmationSheet'
import { translate } from '@/i18n/i18n'
import type { GrabModeHook } from './useGrabMode'
import type { BrowserPageGrabToastState, GrabIntent } from '../describe-page/browser-page-types'

export function runBrowserGrabActionShortcut({
  key,
  grabIntent,
  grab,
  grabPayloadRef,
  toolTargetIdRef,
  recordFeatureInteraction,
  showGrabToast
}: {
  key: 'c' | 's'
  grabIntent: GrabIntent
  grab: GrabModeHook
  grabPayloadRef: MutableRefObject<BrowserGrabPayload | null>
  toolTargetIdRef: MutableRefObject<string>
  recordFeatureInteraction: (feature: 'browser-grab') => void | Promise<void>
  showGrabToast: (
    message: string,
    type: BrowserPageGrabToastState['type'],
    payload?: BrowserGrabPayload | null
  ) => void
}): void {
  if (grabIntent === 'annotate') {
    return
  }
  const operationToken = grab.getOperationToken()
  const toolTargetId = toolTargetIdRef.current
  const copyFromPayload = (payload: BrowserGrabPayload): void => {
    if (!grab.isCurrentOperationToken(operationToken)) {
      return
    }
    if (key === 'c') {
      const text = formatGrabPayloadAsText(payload)
      void window.api.ui.writeClipboardText(text)
      recordFeatureInteraction('browser-grab')
      showGrabToast(
        translate(
          'auto.components.browser.pane.annotate.use.browser.page.grab.annotations.0c7b9b2b7a',
          'Copied'
        ),
        'success',
        payload
      )
    } else {
      const dataUrl = payload.screenshot?.dataUrl
      if (dataUrl?.startsWith('data:image/png;base64,')) {
        void window.api.ui.writeClipboardImage(dataUrl)
        recordFeatureInteraction('browser-grab')
        showGrabToast(
          translate(
            'auto.components.browser.pane.annotate.use.browser.page.grab.annotations.c937229f19',
            'Screenshotted'
          ),
          'success',
          payload
        )
      } else {
        showGrabToast('No screenshot available', 'error', payload)
      }
    }
  }

  if (grab.state === 'confirming') {
    // Why: right-click (contextMenu) skips the left-click auto-copy, so C must still work here.
    if (grab.contextMenu && key === 'c') {
      const currentPayload = grabPayloadRef.current
      if (currentPayload) {
        copyFromPayload(currentPayload)
      }
      grab.rearm()
    } else if (key === 's') {
      const currentPayload = grabPayloadRef.current
      if (currentPayload) {
        copyFromPayload(currentPayload)
      }
      grab.rearm()
    }
  } else {
    // armed/awaiting — extract hovered element via IPC without clicking
    void (async () => {
      let result: BrowserExtractHoverResult
      try {
        result = await grab.transport.extractHoverPayload({
          browserPageId: toolTargetId
        })
      } catch {
        if (!grab.isCurrentOperationToken(operationToken)) {
          return
        }
        // Why: the guest can be destroyed or the IPC channel torn down mid-shortcut; surface it like a miss instead of an unhandled rejection.
        showGrabToast('Could not read the hovered element', 'error')
        return
      }
      if (!grab.isCurrentOperationToken(operationToken)) {
        return
      }
      if (!result.ok) {
        showGrabToast('No element hovered', 'error')
        return
      }
      let payload = result.payload

      if (key === 's') {
        try {
          const ssResult = await grab.transport.captureSelectionScreenshot({
            browserPageId: toolTargetId,
            rect: payload.target.rectViewport
          })
          if (!grab.isCurrentOperationToken(operationToken)) {
            return
          }
          if (ssResult.ok) {
            payload = { ...payload, screenshot: ssResult.screenshot }
          }
        } catch {
          // Screenshot failure is non-fatal for the copy flow
        }
      }

      copyFromPayload(payload)
    })()
  }
}
