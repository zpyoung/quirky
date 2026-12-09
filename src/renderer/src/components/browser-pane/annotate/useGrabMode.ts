import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type {
  BrowserGrabPayload,
  BrowserGrabRejectReason,
  BrowserGrabResult,
  BrowserGrabScreenshot,
  BrowserSetGrabModeResult
} from '../../../../../shared/browser-grab-types'
import { useMountedRef } from '@/hooks/useMountedRef'
import { translate } from '@/i18n/i18n'
import { isEditableKeyboardTarget } from '../host-guest/browser-keyboard'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/app-keyboard-router'
import {
  ipcBrowserGuestToolsTransport,
  type BrowserGuestToolsTransport
} from './browser-guest-tools-transport'

export type GrabModeState = 'idle' | 'armed' | 'awaiting' | 'confirming' | 'error'

export type GrabModeHook = {
  state: GrabModeState
  payload: BrowserGrabPayload | null
  error: string | null
  /** True when the user right-clicked to select, signalling the renderer
   *  should show the full action menu instead of auto-copying. */
  contextMenu: boolean
  toggle: () => void
  cancel: () => void
  /** Called after Copy — re-arms grab for another pick. */
  rearm: () => void
  getOperationToken: () => number
  isCurrentOperationToken: (token: number) => boolean
  transport: BrowserGuestToolsTransport
}

let opIdCounter = 0
function nextOpId(): string {
  return `grab-${++opIdCounter}-${Date.now()}`
}

function getGrabEnableError(reason: BrowserGrabRejectReason): string {
  switch (reason) {
    case 'not-ready':
      return translate(
        'auto.components.browser-pane.grab.errorNotReady',
        "This page isn't ready for element selection yet."
      )
    case 'not-authorized':
      return translate(
        'auto.components.browser-pane.grab.errorNotAuthorized',
        'Browser access was denied.'
      )
    case 'already-active':
      return translate(
        'auto.components.browser-pane.grab.errorAlreadyActive',
        'Element selection is already active.'
      )
    case 'injection-failed':
      return translate(
        'auto.components.browser-pane.grab.errorInjectionFailed',
        'Could not start element selection on this page.'
      )
  }
}

type GrabTarget = { browserPageId: string; transport: BrowserGuestToolsTransport }

function disarmTarget({ browserPageId, transport }: GrabTarget, cancelSelection: boolean): void {
  void transport.setGrabMode({ browserPageId, enabled: false }).catch(() => {})
  if (cancelSelection) {
    void transport.cancelGrab({ browserPageId }).catch(() => {})
  }
}

export function useGrabMode(
  browserPageId: string,
  transport: BrowserGuestToolsTransport = ipcBrowserGuestToolsTransport,
  ownsEscape?: (event: KeyboardEvent) => boolean
): GrabModeHook {
  const [state, setState] = useState<GrabModeState>('idle')
  const [payload, setPayload] = useState<BrowserGrabPayload | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [contextMenu, setContextMenu] = useState(false)
  const activeOpIdRef = useRef<string | null>(null)
  const activeTargetRef = useRef<GrabTarget | null>(null)
  const armGenerationRef = useRef(0)
  const committedTargetRef = useRef<GrabTarget | null>(null)
  const mountedRef = useMountedRef()

  const getOperationToken = useCallback((): number => armGenerationRef.current, [])
  const isCurrentOperationToken = useCallback(
    (token: number): boolean =>
      mountedRef.current && armGenerationRef.current === token && activeTargetRef.current !== null,
    [mountedRef]
  )

  const disarm = useCallback(() => {
    const target = activeTargetRef.current
    const hasPendingSelection = activeOpIdRef.current !== null
    armGenerationRef.current += 1
    activeTargetRef.current = null
    activeOpIdRef.current = null
    if (target) {
      disarmTarget(target, hasPendingSelection)
    }
  }, [])

  const cancel = useCallback(() => {
    disarm()
    setState('idle')
    setPayload(null)
    setError(null)
    setContextMenu(false)
  }, [disarm])

  useLayoutEffect(() => {
    const previous = committedTargetRef.current
    committedTargetRef.current = { browserPageId, transport }
    if (
      previous &&
      (previous.browserPageId !== browserPageId || previous.transport !== transport)
    ) {
      cancel()
    }
  }, [browserPageId, cancel, transport])

  useEffect(() => disarm, [disarm])

  const armAndAwait = useCallback(async () => {
    if (!browserPageId) {
      return
    }
    const target = { browserPageId, transport }
    const armGeneration = (armGenerationRef.current += 1)
    activeTargetRef.current = target
    setState('armed')

    // A rejected invoke (lost reply) must end in the error state, not a stuck 'armed'.
    const setResult = await transport
      .setGrabMode({ browserPageId, enabled: true })
      .catch((): BrowserSetGrabModeResult => ({ ok: false, reason: 'injection-failed' }))
    if (!isCurrentOperationToken(armGeneration)) {
      const current = activeTargetRef.current
      if (
        setResult.ok &&
        (!current || current.browserPageId !== browserPageId || current.transport !== transport)
      ) {
        disarmTarget(target, true)
      }
      return
    }
    if (!setResult.ok) {
      activeTargetRef.current = null
      setState('error')
      setError(getGrabEnableError(setResult.reason))
      return
    }

    // Generate opId and await selection
    const opId = nextOpId()
    activeOpIdRef.current = opId

    setState('awaiting')
    const result = await transport
      .awaitGrabSelection({ browserPageId, opId })
      .catch((): BrowserGrabResult => ({ opId, kind: 'error', reason: 'Selection failed' }))

    // Ignore stale results
    if (!isCurrentOperationToken(armGeneration) || activeOpIdRef.current !== opId) {
      return
    }

    activeOpIdRef.current = null

    if (result.kind === 'selected' || result.kind === 'context-selected') {
      // Capture screenshot for the selected element
      let screenshot: BrowserGrabScreenshot | null = null
      try {
        const ssResult = await transport.captureSelectionScreenshot({
          browserPageId,
          rect: result.payload.target.rectViewport
        })
        if (ssResult.ok) {
          screenshot = ssResult.screenshot
        }
      } catch {
        // Screenshot failure is non-fatal
      }
      if (!isCurrentOperationToken(armGeneration)) {
        return
      }

      setContextMenu(result.kind === 'context-selected')
      setPayload({ ...result.payload, screenshot })
      setState('confirming')
    } else if (result.kind === 'cancelled') {
      activeTargetRef.current = null
      setState('idle')
      setPayload(null)
    } else {
      activeTargetRef.current = null
      disarmTarget(target, false)
      setState('error')
      setError(result.reason)
    }
  }, [browserPageId, isCurrentOperationToken, transport])

  const toggle = useCallback(() => {
    if ((state === 'idle' || state === 'error') && activeTargetRef.current === null) {
      setError(null)
      setPayload(null)
      setContextMenu(false)
      void armAndAwait()
    } else {
      cancel()
    }
  }, [state, armAndAwait, cancel])

  // Keep the picker armed for the next selection without reopening the tool.
  const rearm = useCallback(() => {
    // Why: set state to 'armed' immediately so the dropdown menu closes
    // before armAndAwait starts its async IPC calls. Without this, the state
    // stays 'confirming' during the gap, causing the dropdown to flash.
    setState('armed')
    setPayload(null)
    setError(null)
    setContextMenu(false)
    void armAndAwait()
  }, [armAndAwait])

  useEffect(() => {
    if (state === 'idle') {
      return
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      const target = event.target
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        (ownsEscape && !ownsEscape(event)) ||
        isEditableKeyboardTarget(target) ||
        (target instanceof Element &&
          target.closest(
            '[data-slot="select-trigger"], [data-slot="select-content"], [data-slot="annotation-edit"], [data-slot="dialog-content"]'
          ))
      ) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      cancel()
    }
    addAppKeyListener('keydown', handleKeyDown)
    return () => removeAppKeyListener('keydown', handleKeyDown)
  }, [state, cancel, ownsEscape])

  return {
    state,
    payload,
    error,
    contextMenu,
    toggle,
    cancel,
    rearm,
    getOperationToken,
    isCurrentOperationToken,
    transport
  }
}
