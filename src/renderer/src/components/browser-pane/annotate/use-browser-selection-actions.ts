import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'
import { translate } from '@/i18n/i18n'
import type { BrowserDomNavDirection } from '../../../../../shared/browser-dom-navigation'
import type { BrowserGrabPayload, GrabIntent } from '../../../../../shared/browser-grab-types'
import type { GrabModeHook } from './useGrabMode'
import { formatGrabPayloadAsText } from './GrabConfirmationSheet'
import { replaceBrowserSelectionAnchor } from './browser-element-selection'

type ShowToast = (
  message: string,
  type: 'success' | 'error',
  payload?: BrowserGrabPayload | null
) => void

export function useBrowserSelectionActions({
  grab,
  grabPayloadRef,
  pageId,
  intent,
  pending,
  setPending,
  showToast
}: {
  grab: GrabModeHook
  grabPayloadRef: RefObject<BrowserGrabPayload | null>
  pageId: string
  intent: GrabIntent
  pending: BrowserGrabPayload | null
  setPending: (payload: BrowserGrabPayload | null) => void
  showToast: ShowToast
}) {
  const inFlight = useRef<number | null>(null)
  const currentPending = useRef(pending)
  useLayoutEffect(() => {
    currentPending.current = pending
  }, [pending])
  const { selectedPayloads, updateSelectedPayloads } = grab
  const clear = useCallback(() => {
    updateSelectedPayloads(() => [])
    if (pending) {
      setPending(null)
    }
    if (grab.state === 'confirming') {
      grab.rearm()
    }
  }, [grab, pending, setPending, updateSelectedPayloads])
  const copy = useCallback(
    (cut = false): boolean => {
      const anchor = currentPending.current ?? grabPayloadRef.current
      const targets = selectedPayloads.length ? selectedPayloads : anchor ? [anchor] : []
      if (!targets.length) {
        return false
      }
      const token = grab.getOperationToken()
      const text =
        targets.length === 1
          ? formatGrabPayloadAsText(targets[0])
          : targets
              .map((payload, index) => `## ${index + 1}\n${formatGrabPayloadAsText(payload)}`)
              .join('\n\n')
      void window.api.ui.writeClipboardText(text).then(
        () => {
          if (!grab.isCurrentOperationToken(token)) {
            return
          }
          if (cut) {
            updateSelectedPayloads((current) => (current === selectedPayloads ? [] : current))
            if (pending && currentPending.current === pending) {
              setPending(null)
            }
            if (grab.state === 'confirming') {
              grab.rearm()
            }
          }
          showToast(
            cut
              ? translate('browser.annotateSelection.cutDone', 'Cut selection')
              : translate(
                  'auto.components.browser.pane.annotate.use.browser.page.grab.annotations.0c7b9b2b7a',
                  'Copied'
                ),
            translate(
              'auto.components.browser.pane.annotate.use.browser.selection.actions.fd03f8ef0b',
              'success'
            ),
            targets.at(-1)
          )
        },
        () => {
          if (grab.isCurrentOperationToken(token)) {
            showToast(
              translate('browser.annotateSelection.copyFailed', 'Could not copy selection'),
              translate(
                'auto.components.browser.pane.annotate.use.browser.selection.actions.2aaf91c859',
                'error'
              ),
              targets.at(-1)
            )
          }
        }
      )
      return true
    },
    [grab, grabPayloadRef, pending, selectedPayloads, setPending, showToast, updateSelectedPayloads]
  )
  const remove = useCallback(
    (index: number): void => {
      const next = selectedPayloads.filter((_, i) => index !== i)
      updateSelectedPayloads(() => next)
      if (pending) {
        setPending(next.at(-1) ?? null)
      }
      if (next.length === 0 && grab.state === 'confirming') {
        grab.rearm()
      }
    },
    [grab, pending, selectedPayloads, setPending, updateSelectedPayloads]
  )
  const navigate = useCallback(
    (direction: BrowserDomNavDirection): boolean => {
      const navigateGrab = grab.transport.navigateGrabSelection
      if (!pageId || !navigateGrab || (grab.state !== 'awaiting' && grab.state !== 'confirming')) {
        return false
      }
      const token = grab.getOperationToken()
      if (inFlight.current !== null) {
        return true
      }
      inFlight.current = token
      void navigateGrab({ browserPageId: pageId, direction })
        .then((result) => {
          if (!result.ok || !grab.isCurrentOperationToken(token)) {
            return
          }
          if (selectedPayloads.length > 0) {
            updateSelectedPayloads((current) =>
              current === selectedPayloads
                ? replaceBrowserSelectionAnchor(current, result.payload)
                : current
            )
          }
          if (pending && currentPending.current === pending && intent === 'annotate') {
            setPending(result.payload)
          } else if (intent === 'copy' && grab.state === 'confirming') {
            grabPayloadRef.current = result.payload
          }
        })
        .catch(() => {})
        .finally(() => {
          if (inFlight.current === token) {
            inFlight.current = null
          }
        })
      return true
    },
    [
      grab,
      grabPayloadRef,
      intent,
      pageId,
      pending,
      selectedPayloads,
      setPending,
      updateSelectedPayloads
    ]
  )

  return { copy, clear, remove, navigate }
}
