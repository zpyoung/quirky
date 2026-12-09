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
  const confirming = grab.state === 'confirming'

  void (async () => {
    let payload = confirming ? grabPayloadRef.current : null
    if (!confirming) {
      let result: BrowserExtractHoverResult
      try {
        result = await grab.transport.extractHoverPayload({ browserPageId: toolTargetId })
      } catch {
        if (grab.isCurrentOperationToken(operationToken)) {
          showGrabToast('Could not read the hovered element', 'error')
        }
        return
      }
      if (!grab.isCurrentOperationToken(operationToken)) {
        return
      }
      if (!result.ok) {
        showGrabToast('No element hovered', 'error')
        return
      }
      payload = result.payload
    }
    if (!payload || !grab.isCurrentOperationToken(operationToken)) {
      return
    }

    if (key === 's' && !payload.screenshot) {
      try {
        const screenshot = await grab.transport.captureSelectionScreenshot({
          browserPageId: toolTargetId,
          ...(payload.page.selectionId ? { selectionId: payload.page.selectionId } : {}),
          rect: payload.target.rectViewport
        })
        if (screenshot.ok) {
          payload = { ...payload, screenshot: screenshot.screenshot }
        }
      } catch {
        // Selection content does not depend on its screenshot being available.
      }
      if (!grab.isCurrentOperationToken(operationToken)) {
        return
      }
    }

    try {
      if (key === 'c') {
        await window.api.ui.writeClipboardText(formatGrabPayloadAsText(payload))
      } else {
        const image = payload.screenshot?.dataUrl
        if (!image?.startsWith('data:image/png;base64,')) {
          showGrabToast('No screenshot available', 'error', payload)
          return
        }
        await window.api.ui.writeClipboardImage(image)
      }
    } catch {
      if (grab.isCurrentOperationToken(operationToken)) {
        showGrabToast(
          translate('browser.annotateSelection.copyFailed', 'Could not copy selection'),
          'error',
          payload
        )
      }
      return
    }
    if (!grab.isCurrentOperationToken(operationToken)) {
      return
    }
    recordFeatureInteraction('browser-grab')
    showGrabToast(
      key === 'c'
        ? translate(
            'auto.components.browser.pane.annotate.use.browser.page.grab.annotations.0c7b9b2b7a',
            'Copied'
          )
        : translate(
            'auto.components.browser.pane.annotate.use.browser.page.grab.annotations.c937229f19',
            'Screenshotted'
          ),
      'success',
      payload
    )
    if (confirming) {
      grab.rearm()
    }
  })()
}
