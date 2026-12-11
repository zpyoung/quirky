import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  type Dispatch,
  type SetStateAction
} from 'react'
import type { RpcClient } from '../transport/rpc-client'
import { isRpcDeliveryUnknown } from '../transport/rpc-delivery-ambiguity'
import type { BrowserScreencastFrameMetadata } from '../transport/browser-screencast-protocol'
import {
  browserDialogAccept,
  browserDialogDismiss,
  browserInsertText,
  browserKeypress,
  browserPagePromptAnswer,
  browserPointerClick,
  browserPointerDown,
  browserPointerMove,
  browserPointerUp
} from './mobile-browser-command-operations'
import type { BrowserPageCommandSend, BrowserPageParams } from './use-mobile-browser-request'
import {
  computeBrowserTouchClickRadiusCss,
  mapScreenToBrowserPoint,
  type BrowserPoint,
  type BrowserTouchLayout,
  type BrowserZoomState
} from './browser-touch-geometry'
import type { BrowserPointerModifier } from './MobileBrowserPointerModifiers'
import type { BrowserDialogState } from './mobile-browser-stream-events'
import { useMobileBrowserWheelQueue } from './use-mobile-browser-wheel-queue'
import { BrowserPageInputQueue, type BrowserTypingStep } from './browser-page-input-queue'

const TOUCH_CLICK_RADIUS_DIP = 14
type SendBrowserRequest = (
  send: BrowserPageCommandSend,
  options?: { showBusy?: boolean; suppressError?: boolean; timeoutMs?: number }
) => Promise<unknown | null>

type MobileBrowserCommandArgs = {
  client: RpcClient | null
  frameMetadataRef: { current: BrowserScreencastFrameMetadata | null }
  isInputBlocked: () => boolean
  keyboardValue: string
  layoutRef: { current: BrowserTouchLayout | null }
  onToast: (message: string, durationMs?: number) => void
  pageParams: () => BrowserPageParams | null
  pointerModifiers: BrowserPointerModifier[]
  sendBrowserRequest: SendBrowserRequest
  supportsFileChooserNotice?: boolean
  setDialog: Dispatch<SetStateAction<BrowserDialogState | null>>
  setError: Dispatch<SetStateAction<string | null>>
  setKeyboardValue: Dispatch<SetStateAction<string>>
  setPointerModifiers: Dispatch<SetStateAction<BrowserPointerModifier[]>>
  zoomRef: { current: BrowserZoomState }
}

export function useMobileBrowserCommands(args: MobileBrowserCommandArgs) {
  const {
    client,
    frameMetadataRef,
    isInputBlocked,
    keyboardValue,
    layoutRef,
    onToast,
    pageParams,
    pointerModifiers,
    sendBrowserRequest,
    supportsFileChooserNotice,
    setDialog,
    setError,
    setKeyboardValue,
    setPointerModifiers,
    zoomRef
  } = args

  const dialogAnswerTokenRef = useRef(0)
  const { commandGenerationRef, commandsMountedRef, sendWheel } = useMobileBrowserWheelQueue({
    client,
    frameMetadataRef,
    layoutRef,
    pageParams,
    setError,
    zoomRef
  })
  const pageInput = useMemo(() => new BrowserPageInputQueue(), [client, pageParams])
  useLayoutEffect(() => {
    pageInput.activate()
    return () => pageInput.retire()
  }, [pageInput])

  const dispatchPointerClick = useCallback(
    async (point: BrowserPoint, button: 'left' | 'right') => {
      const base = pageParams()
      if (!commandsMountedRef.current || !client || !base) {
        return
      }
      const generation = commandGenerationRef.current
      try {
        const response = await browserPointerClick.request(
          client,
          {
            ...base,
            x: point.x,
            y: point.y,
            button,
            modifiers: pointerModifiers,
            ...(supportsFileChooserNotice ? { fileChooserRefusal: 1 } : {}),
            ...(button === 'left'
              ? {
                  radius: computeBrowserTouchClickRadiusCss(
                    layoutRef.current,
                    frameMetadataRef.current,
                    zoomRef.current,
                    TOUCH_CLICK_RADIUS_DIP
                  )
                }
              : {})
          },
          { timeoutMs: 5_000 }
        )
        if (generation !== commandGenerationRef.current) {
          return
        }
        if (response.ok === false && response.error.code === 'browser_file_chooser_opened') {
          onToast(response.error.message, 3000)
          return
        }
        browserPointerClick.interpret(response)
        setError(null)
        return
      } catch (error) {
        // Why: a timed-out click may still run on the host, and the move/down/up replay drops modifiers.
        if (
          generation !== commandGenerationRef.current ||
          isRpcDeliveryUnknown(error) ||
          pointerModifiers.length > 0
        ) {
          return
        }
      }
      try {
        const moveReply = await browserPointerMove.request(client, {
          ...base,
          x: point.x,
          y: point.y
        })
        browserPointerMove.interpret(moveReply)
        if (generation !== commandGenerationRef.current) {
          return
        }
        const downReply = await browserPointerDown.request(client, { ...base, button })
        browserPointerDown.interpret(downReply)
        // Release an admitted press even when its pane retired while mouseDown was pending.
        const upReply = await browserPointerUp.request(client, { ...base, button })
        if (generation !== commandGenerationRef.current) {
          return
        }
        if (upReply.ok === false && upReply.error.code === 'browser_file_chooser_opened') {
          onToast(upReply.error.message, 3000)
          return
        }
        browserPointerUp.interpret(upReply)
        setError(null)
      } catch {
        // Pointer commands can race page navigation. Keep the stream visible;
        // actionable failures still surface through navigation/stream errors.
      }
    },
    [
      client,
      commandGenerationRef,
      commandsMountedRef,
      onToast,
      pageParams,
      pointerModifiers,
      supportsFileChooserNotice
    ]
  )
  const sendPointerClick = useCallback(
    async (point: BrowserPoint, button: 'left' | 'right') => {
      await pageInput.enqueue(async () => {
        await dispatchPointerClick(point, button)
        return true
      }, true)
    },
    [dispatchPointerClick, pageInput]
  )

  const togglePointerModifier = useCallback((modifier: BrowserPointerModifier) => {
    setPointerModifiers((current) =>
      current.includes(modifier)
        ? current.filter((candidate) => candidate !== modifier)
        : [...current, modifier]
    )
  }, [])

  const mapTouchPoint = useCallback((locationX: number, locationY: number): BrowserPoint | null => {
    return mapScreenToBrowserPoint(
      locationX,
      locationY,
      layoutRef.current,
      frameMetadataRef.current,
      zoomRef.current
    )
  }, [])

  const sendLiveInput = useCallback(
    async (steps: readonly BrowserTypingStep[]) => {
      return await pageInput.enqueue(async () => {
        const generation = commandGenerationRef.current
        for (const step of steps) {
          if (
            !commandsMountedRef.current ||
            generation !== commandGenerationRef.current ||
            isInputBlocked()
          ) {
            return false
          }
          const reply = await sendBrowserRequest(
            async (rpc, page, options) => {
              const sendOptions = { ...options, failWhenDisconnected: true }
              if ('text' in step) {
                return browserInsertText.interpret(
                  await browserInsertText.request(rpc, { ...page, text: step.text }, sendOptions)
                )
              }
              const response = await browserKeypress.request(
                rpc,
                { ...page, key: step.key },
                sendOptions
              )
              if (!response.ok && response.error.code === 'browser_file_chooser_opened') {
                onToast(response.error.message, 3000)
              }
              return browserKeypress.interpret(response)
            },
            { suppressError: true }
          )
          if (reply === null) {
            return false
          }
        }
        return true
      })
    },
    [isInputBlocked, onToast, pageInput, sendBrowserRequest]
  )

  const sendKeyboardText = useCallback(async () => {
    const text = keyboardValue
    if (!text) {
      return
    }
    setKeyboardValue('')
    if (await sendLiveInput([{ text }])) {
      onToast('Sent')
    } else {
      setKeyboardValue(text)
    }
  }, [keyboardValue, onToast, sendLiveInput])

  const sendKeypress = useCallback(
    async (key: string) => {
      await sendLiveInput([{ key }])
    },
    [sendLiveInput]
  )

  // The card is the page's block, not an overlay of the pane's: the host's `dialogClosed` is what
  // says the page took the answer, so clearing it on the press would report one it never got.
  const sendDialogCommand = useCallback(
    async (
      method: 'browser.dialogAccept' | 'browser.dialogDismiss',
      dialog: BrowserDialogState,
      promptText?: string
    ) => {
      // The token marks which answer this is. The host takes one per dialog, so the card's buttons
      // go dead while it is in flight, and only the answer that armed the card may write to it:
      // a reply that lands after the page raised its next dialog belongs to neither.
      const token = (dialogAnswerTokenRef.current += 1)
      setDialog((current) =>
        current?.occurrence === dialog.occurrence
          ? { ...current, error: undefined, pending: token }
          : current
      )
      const result = await sendBrowserRequest(
        async (rpc, page, options) => {
          if (dialog.receipt) {
            const response = await browserPagePromptAnswer.request(
              rpc,
              {
                ...dialog.receipt,
                answer:
                  method === 'browser.dialogAccept'
                    ? { accept: true, promptText: promptText ?? dialog.defaultPromptText }
                    : null
              },
              options
            )
            return browserPagePromptAnswer.interpret(response).result === 'answered'
              ? response
              : null
          }
          return method === 'browser.dialogAccept'
            ? browserDialogAccept.interpret(
                await browserDialogAccept.request(
                  rpc,
                  promptText === undefined ? page : { ...page, text: promptText },
                  options
                )
              )
            : browserDialogDismiss.interpret(await browserDialogDismiss.request(rpc, page, options))
        },
        { suppressError: true, timeoutMs: 5_000 }
      )
      // A refused or timed-out answer leaves the page blocked on the same dialog, so the card
      // stays and says so rather than looking like a button that does nothing.
      setDialog((current) =>
        current === null || current.pending !== token
          ? current
          : {
              ...current,
              pending: undefined,
              ...(result === null ? { error: 'That answer did not reach the page.' } : {})
            }
      )
    },
    [sendBrowserRequest]
  )
  return {
    mapTouchPoint,
    pageInput,
    sendLiveInput,
    sendDialogCommand,
    sendKeyboardText,
    sendKeypress,
    sendPointerClick,
    sendWheel,
    togglePointerModifier
  }
}
