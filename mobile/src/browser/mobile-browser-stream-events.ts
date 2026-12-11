import type { Dispatch, SetStateAction } from 'react'
import type { BrowserDialogReceipt } from '../../../src/shared/browser-javascript-dialog'
import { displayBrowserUrl } from './browser-url'
import { shouldSurfaceBrowserError } from './mobile-browser-frame-state'

let dialogOccurrence = 0

/**
 * `error` is set when an answer did not reach the page, which leaves the page still blocked, and
 * `pending` is the token of the answer in flight — the card's buttons are dead while one is.
 */
export type BrowserDialogState = {
  occurrence: number
  dialogType: string
  message: string
  defaultPromptText: string
  receipt?: BrowserDialogReceipt
  error?: string
  pending?: number
}

export type ScreencastEvent = {
  type?: string
  message?: string
  error?: { message?: string }
  dialogType?: string
  defaultPromptText?: string
  receipt?: BrowserDialogReceipt
  subscriptionId?: string
  dialogProtocol?: string
  tab?: { url?: string; title?: string; canGoBack?: boolean; canGoForward?: boolean }
}

type HandleScreencastEventArgs = {
  busyRef: { current: boolean }
  clearStartupTimer: () => void
  event: ScreencastEvent
  lastZoomResetUrlRef: { current: string }
  resetBrowserZoomState: () => void
  setAddressValue: Dispatch<SetStateAction<string>>
  setBusy: Dispatch<SetStateAction<boolean>>
  setDialog: Dispatch<SetStateAction<BrowserDialogState | null>>
  setError: Dispatch<SetStateAction<string | null>>
}

export function handleBrowserScreencastEvent(args: HandleScreencastEventArgs): void {
  const {
    busyRef,
    clearStartupTimer,
    event,
    lastZoomResetUrlRef,
    resetBrowserZoomState,
    setAddressValue,
    setBusy,
    setDialog,
    setError
  } = args

  if (event.type === 'ready') {
    clearStartupTimer()
    if (busyRef.current) {
      busyRef.current = false
      setBusy(false)
    }
    if (typeof event.tab?.url === 'string') {
      setAddressValue(displayBrowserUrl(event.tab.url))
      if (event.tab.url !== lastZoomResetUrlRef.current) {
        lastZoomResetUrlRef.current = event.tab.url
        resetBrowserZoomState()
      }
    }
  } else if (event.type === 'end') {
    clearStartupTimer()
    if (busyRef.current) {
      busyRef.current = false
      setBusy(false)
    }
  } else if (event.type === 'dialog') {
    const dialogType = event.dialogType ?? 'alert'
    const message = event.message ?? 'Browser dialog'
    const defaultPromptText =
      typeof event.defaultPromptText === 'string' ? event.defaultPromptText : ''
    const occurrence = ++dialogOccurrence
    setDialog((current) =>
      (
        event.receipt
          ? current?.receipt?.requestId === event.receipt.requestId
          : current?.dialogType === dialogType && current.message === message
      )
        ? current
        : { dialogType, message, defaultPromptText, occurrence, receipt: event.receipt }
    )
  } else if (event.type === 'dialogClosed') {
    setDialog((current) =>
      event.receipt && current?.receipt?.requestId !== event.receipt.requestId ? current : null
    )
  } else if (event.type === 'error') {
    clearStartupTimer()
    if (busyRef.current) {
      busyRef.current = false
      setBusy(false)
    }
    const message = event.message ?? event.error?.message ?? 'Browser stream failed.'
    if (shouldSurfaceBrowserError(message)) {
      setError(message)
    }
  }
}
