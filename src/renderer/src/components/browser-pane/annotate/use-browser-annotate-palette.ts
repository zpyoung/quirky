import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { createBrowserUuid } from '@/lib/browser-uuid'
import { waitForPromiseWithSignal } from '../../../../../shared/abort-signal-reason'
import { BROWSER_GRAB_CLEAN_VIEWER_BUDGET_MS } from '../../../../../shared/browser-grab-clean-capture'
import type { GrabIntent } from '../../../../../shared/browser-grab-types'
import type { GrabModeHook } from './useGrabMode'
import type { BrowserPageGrabAnnotations } from './use-browser-page-grab-annotations'
import type { MarkupModeController } from './useMarkupMode'
import { flattenMarkupBaseImage } from './markup-base-image'

export type BrowserAnnotateTool = GrabIntent | 'draw'

export type BrowserAnnotatePaletteController = {
  activeTool: BrowserAnnotateTool | null
  close: () => void
  reset: () => void
  seeThrough: boolean
  setSeeThrough: (value: boolean) => void
  select: (tool: BrowserAnnotateTool, toggle?: boolean) => void
  ownsKeys: (event: KeyboardEvent) => boolean
}

export function useBrowserAnnotatePalette({
  markup,
  grab,
  grabAnnotations,
  pageId,
  available,
  ownsKeys
}: {
  markup: MarkupModeController | undefined
  grab: GrabModeHook
  grabAnnotations: BrowserPageGrabAnnotations
  pageId: string
  available: boolean
  ownsKeys: (event: KeyboardEvent) => boolean
}): BrowserAnnotatePaletteController {
  const [seeThrough, setSeeThrough] = useState(false)
  const pending = useRef<{ cancel: () => void } | null>(null)
  const cancelPending = useCallback(() => {
    const capture = pending.current
    pending.current = null
    capture?.cancel()
  }, [])
  const { cancelPendingBrowserCapture, startGrabIntent } = grabAnnotations
  const cancelMarkup = markup?.cancel
  const revision = useRef(0)
  const undoToast = useRef<string | number | null>(null)
  const invalidateUndo = useCallback(() => {
    revision.current += 1
    if (undoToast.current !== null) {
      toast.dismiss(undoToast.current)
      undoToast.current = null
    }
  }, [])
  const reset = useCallback(() => {
    cancelPending()
    invalidateUndo()
    cancelMarkup?.()
    setSeeThrough(false)
  }, [cancelMarkup, cancelPending, invalidateUndo])

  useLayoutEffect(() => reset, [available, pageId, reset])

  const leaveDrawing = useCallback(() => {
    cancelPending()
    invalidateUndo()
    const restore = markup?.takeDraft()
    cancelMarkup?.()
    if (restore) {
      const token = revision.current
      undoToast.current = toast(
        translate('browser.annotatePalette.discarded', 'Drawing discarded'),
        {
          action: {
            label: translate('browser.annotatePalette.undo', 'Undo'),
            onClick: () => {
              if (revision.current === token) {
                invalidateUndo()
                cancelPendingBrowserCapture()
                restore()
              }
            }
          }
        }
      )
    }
  }, [cancelMarkup, cancelPending, cancelPendingBrowserCapture, invalidateUndo, markup])

  const close = useCallback(() => {
    cancelPendingBrowserCapture()
    if (markup?.isActive) {
      leaveDrawing()
    }
    setSeeThrough(false)
  }, [cancelPendingBrowserCapture, leaveDrawing, markup?.isActive])

  const select = useCallback(
    (tool: BrowserAnnotateTool, toggle = false): void => {
      if (!available || !markup) {
        return
      }
      const grabActive = grab.state !== 'idle' && grab.state !== 'error'
      const currentTool = markup.isActive ? 'draw' : grabActive ? grabAnnotations.grabIntent : null
      if (tool === currentTool) {
        if (toggle) {
          close()
        }
        return
      }
      if (tool !== 'draw') {
        if (markup.isActive) {
          leaveDrawing()
        }
        startGrabIntent(tool)
        return
      }

      invalidateUndo()
      cancelPendingBrowserCapture()
      const captureClean = grab.transport.captureCleanPage
      if (!captureClean) {
        if (!grabActive) {
          void markup.start()
        }
        return
      }
      const requestId = `draw-${createBrowserUuid()}`
      const args = { browserPageId: pageId, requestId }
      void markup.start(async () => {
        const controller = new AbortController()
        const { signal } = controller
        const cancel = (): void => {
          if (signal.aborted) {
            return
          }
          controller.abort()
          void grab.transport.cancelGrab(args).catch(() => {})
        }
        pending.current = { cancel }
        const timer = setTimeout(cancel, BROWSER_GRAB_CLEAN_VIEWER_BUDGET_MS)
        const request = pending.current
        const prepareImage = async () => {
          const capture = await captureClean(args, signal)
          if (signal.aborted || !capture || pending.current !== request) {
            throw new Error('Clean page capture was cancelled or unavailable')
          }
          return flattenMarkupBaseImage(capture)
        }
        try {
          return await waitForPromiseWithSignal(prepareImage(), signal)
        } finally {
          clearTimeout(timer)
          if (pending.current === request) {
            pending.current = null
          }
        }
      })
    },
    [
      available,
      cancelPendingBrowserCapture,
      close,
      grab.state,
      grab.transport,
      grabAnnotations.grabIntent,
      invalidateUndo,
      leaveDrawing,
      markup,
      pageId,
      startGrabIntent
    ]
  )

  const activeTool: BrowserAnnotateTool | null =
    available && markup
      ? markup.isActive
        ? 'draw'
        : grab.state === 'idle'
          ? null
          : grabAnnotations.grabIntent
      : null

  return useMemo(
    () => ({ activeTool, close, reset, seeThrough, setSeeThrough, select, ownsKeys }),
    [activeTool, close, reset, seeThrough, select, ownsKeys]
  )
}
