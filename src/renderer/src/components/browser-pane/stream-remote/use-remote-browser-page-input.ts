import { useCallback, useEffect, useRef, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { getShortcutPlatform } from '@/hooks/useShortcutLabel'
import type { BrowserMouseModifier } from '../../../../../shared/rpc-contract/browser-params'
import {
  isRemoteBrowserInputOpenedDialogError,
  isRemoteBrowserPageMissingError
} from './remote-browser-stream-errors'
import {
  RemoteBrowserInputQueue,
  type LatestRemoteBrowserInput
} from './remote-browser-input-queue'
import {
  useRemoteBrowserPageKeyboard,
  type RunRemoteBrowserEditCommand
} from './use-remote-browser-page-keyboard'
import type { RemoteBrowserStreamLifecycle } from './remote-browser-stream-lifecycle'
import type {
  RemoteBrowserOperationToken,
  RemoteBrowserViewportSize
} from './remote-browser-stream-tokens'
import type { BrowserScreencastFrameMetadata } from '../../../../../shared/browser-screencast-protocol'
import {
  getRemoteBrowserMouseButton,
  mapRemoteBrowserClientPoint,
  resolveRemoteBrowserCssViewport,
  type RemoteBrowserPaneNotice,
  type RemoteBrowserMouseButton,
  type RemoteBrowserRuntimeTarget
} from './remote-browser-page-input-model'
import { useRemoteBrowserSelectPopup } from './remote-browser-select-popup'

function pointerModifiers(
  event: React.PointerEvent,
  right: boolean
): BrowserMouseModifier[] | undefined {
  if (!event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
    return undefined
  }
  const modifiers: BrowserMouseModifier[] = []
  if (event.metaKey) {
    modifiers.push('cmd')
  }
  if (event.ctrlKey && !right) {
    modifiers.push('ctrl')
  }
  if (event.altKey) {
    modifiers.push('alt')
  }
  if (event.shiftKey) {
    modifiers.push('shift')
  }
  return modifiers.length > 0 ? modifiers : undefined
}

export function useRemoteBrowserPageInputQueue(): {
  inputQueue: RemoteBrowserInputQueue
  enqueueRemoteInput: (operation: () => Promise<void>) => Promise<void>
  clearPendingRemoteInput: () => void
  resetRemoteInputQueue: () => void
} {
  const [inputQueue] = useState(() => new RemoteBrowserInputQueue())
  const enqueueRemoteInput = useCallback(
    (operation: () => Promise<void>): Promise<void> => inputQueue.enqueue(operation),
    [inputQueue]
  )
  const clearPendingRemoteInput = useCallback((): void => inputQueue.clearLatest(), [inputQueue])
  const resetRemoteInputQueue = useCallback((): void => inputQueue.reset(), [inputQueue])
  return { inputQueue, enqueueRemoteInput, clearPendingRemoteInput, resetRemoteInputQueue }
}

export function useRemoteBrowserPageInput({
  busy,
  pickerAvailable,
  pagePointerOwned,
  multiPickAvailable = false,
  inputQueue,
  imageRef,
  keyboardProxyRef,
  remoteViewportRef,
  remoteCssViewportSizeRef,
  remoteViewportSizeRef,
  frameMetadata,
  readPageUrl,
  runtimeTarget,
  lifecycle,
  runtimeWorktree,
  enqueueRemoteInput,
  createRemoteOperationToken,
  isCurrentRemoteOperationToken,
  closeMissingRemotePage,
  scheduleRemoteTabInfoRefresh,
  setPaneNotice
}: {
  busy: boolean
  pickerAvailable: boolean
  /** A page tool (the element picker) owns the pointer: hover and right presses go to the page. */
  pagePointerOwned: boolean
  multiPickAvailable?: boolean
  inputQueue: RemoteBrowserInputQueue
  imageRef: React.RefObject<HTMLImageElement | null>
  keyboardProxyRef: React.RefObject<HTMLTextAreaElement | null>
  remoteViewportRef: React.RefObject<HTMLDivElement | null>
  remoteCssViewportSizeRef: React.MutableRefObject<RemoteBrowserViewportSize | null>
  remoteViewportSizeRef: React.MutableRefObject<RemoteBrowserViewportSize | null>
  frameMetadata: BrowserScreencastFrameMetadata | null
  readPageUrl: () => string | undefined
  runtimeTarget: () => RemoteBrowserRuntimeTarget | null
  lifecycle: RemoteBrowserStreamLifecycle
  runtimeWorktree: string
  enqueueRemoteInput: (operation: () => Promise<void>) => Promise<void>
  createRemoteOperationToken: (remotePageId?: string | null) => RemoteBrowserOperationToken | null
  isCurrentRemoteOperationToken: (token: RemoteBrowserOperationToken) => boolean
  closeMissingRemotePage: (remotePageId?: string | null) => void
  scheduleRemoteTabInfoRefresh: (token: RemoteBrowserOperationToken, delayMs?: number) => void
  setPaneNotice: (notice: RemoteBrowserPaneNotice | null) => void
}): {
  getRemoteImagePoint: (event: {
    clientX: number
    clientY: number
  }) => { x: number; y: number } | null
  handleRemotePointerDown: (event: React.PointerEvent<HTMLImageElement>) => void
  handleRemotePointerUp: (event: React.PointerEvent<HTMLImageElement>) => void
  handleRemotePointerMove: (event: React.PointerEvent<HTMLImageElement>) => void
  handleRemoteScreenshotKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void
  handleRemoteScreenshotPaste: (event: React.ClipboardEvent<HTMLElement>) => void
  handleRemoteTextInput: React.ReactEventHandler<HTMLTextAreaElement>
  sendRemoteKeyboardInput: ReturnType<
    typeof useRemoteBrowserPageKeyboard
  >['sendRemoteKeyboardInput']
  runRemoteEditCommand: RunRemoteBrowserEditCommand
  selectPopup: React.JSX.Element | null
} {
  const heldPointer = useRef<{
    pointerId: number
    button: RemoteBrowserMouseButton
    token: RemoteBrowserOperationToken
    point: { x: number; y: number }
  } | null>(null)
  const readCssViewport = useCallback(() => {
    const image = imageRef.current
    if (!image || !remoteViewportRef.current) {
      return null
    }
    return resolveRemoteBrowserCssViewport({
      cssViewportSize: remoteCssViewportSizeRef.current,
      requestedViewportSize: remoteViewportSizeRef.current,
      frameMetadata,
      naturalSize: { width: image.naturalWidth, height: image.naturalHeight }
    })
  }, [frameMetadata, imageRef, remoteCssViewportSizeRef, remoteViewportRef, remoteViewportSizeRef])
  const {
    checkAfterDown,
    readAfterUp,
    readAfterKey,
    forgetSelectFocus,
    closeForPageInput,
    element: selectPopup
  } = useRemoteBrowserSelectPopup({
    busy,
    imageRef,
    keyboardProxyRef,
    readCssViewport,
    readPageUrl,
    runtimeWorktree,
    isCurrentRemoteOperationToken,
    enqueueRemoteInput,
    scheduleRemoteTabInfoRefresh,
    setPaneNotice
  })
  const additivePressRef = useRef<number | null>(null)
  const getRemoteImagePoint = useCallback(
    (event: { clientX: number; clientY: number }): { x: number; y: number } | null => {
      const image = imageRef.current
      const cssViewport = readCssViewport()
      if (!image || !cssViewport) {
        return null
      }
      return mapRemoteBrowserClientPoint({
        clientX: event.clientX,
        clientY: event.clientY,
        frameRect: image.getBoundingClientRect(),
        cssViewport
      })
    },
    [imageRef, readCssViewport]
  )

  const handleRemotePointerDown = (event: React.PointerEvent<HTMLImageElement>): void => {
    if (busy) {
      return
    }
    const target = runtimeTarget()
    const pageId = lifecycle.tokens.remotePage
    const image = imageRef.current
    const operationToken = pageId ? createRemoteOperationToken(pageId) : null
    const point = getRemoteImagePoint(event)
    const controlClick = event.button === 0 && event.ctrlKey && getShortcutPlatform() === 'darwin'
    const button = controlClick ? 'right' : getRemoteBrowserMouseButton(event.button)
    const hostContextMenus = lifecycle.hostContextMenus
    const requestedMenu = button === 'right' && !pagePointerOwned
    if (requestedMenu && !hostContextMenus.supported) {
      return
    }
    if (!target || !pageId || !image || !operationToken || !point || !button) {
      return
    }
    const menuPress = requestedMenu
      ? hostContextMenus.notePress(event.clientX, event.clientY, point.x, point.y)
      : null
    if (!menuPress) {
      hostContextMenus.clearPress()
    }
    heldPointer.current = { pointerId: event.pointerId, token: operationToken, point, button }
    const modifiers = pointerModifiers(event, button === 'right')
    event.preventDefault()
    if (event.pointerType !== 'touch' && event.pointerType !== 'pen') {
      keyboardProxyRef.current?.focus({ preventScroll: true })
    }
    const additive = multiPickAvailable && pagePointerOwned && button === 'left' && event.shiftKey
    if (additive) {
      additivePressRef.current = event.pointerId
      heldPointer.current = null
    }
    // Why: a release over the letterbox gutter or outside the pane must still send mouseUp, or
    // the host page keeps the button held.
    if (typeof image.setPointerCapture === 'function') {
      try {
        image.setPointerCapture(event.pointerId)
      } catch {
        // The pointer is already gone; its release will not arrive anywhere to capture.
      }
    }
    setPaneNotice(null)
    enqueueRemoteInput(async () => {
      if (!isCurrentRemoteOperationToken(operationToken)) {
        return
      }
      closeForPageInput()
      forgetSelectFocus()
      try {
        const params = { worktree: runtimeWorktree, page: pageId }
        if (additive) {
          await callRuntimeRpc(
            target,
            'browser.mouseClick',
            { ...params, ...point, button, modifiers: ['shift'] },
            { timeoutMs: 15_000, suppressFeatureInteraction: true }
          )
          return
        }
        const positioned = lifecycle.supportsPositionedPointer
        if (!positioned) {
          await callRuntimeRpc(
            target,
            'browser.mouseMove',
            { ...params, x: point.x, y: point.y },
            { timeoutMs: 15_000, suppressFeatureInteraction: true }
          )
          if (!isCurrentRemoteOperationToken(operationToken)) {
            return
          }
        }
        const contextMenuRequest = menuPress ? hostContextMenus.sendPress(menuPress) : undefined
        await callRuntimeRpc(
          target,
          'browser.mouseDown',
          {
            ...params,
            button,
            ...(positioned ? { x: point.x, y: point.y } : {}),
            ...(modifiers ? { modifiers } : {}),
            ...(contextMenuRequest ? { contextMenuRequest } : {})
          },
          { timeoutMs: 15_000, suppressFeatureInteraction: true }
        )
        if (button === 'left' && !pagePointerOwned && !modifiers) {
          checkAfterDown({ target, pageId, operationToken })
        }
      } catch (error) {
        if (menuPress) {
          hostContextMenus.clearPress(menuPress)
        }
        if (isCurrentRemoteOperationToken(operationToken)) {
          if (isRemoteBrowserPageMissingError(error)) {
            closeMissingRemotePage(pageId)
            return
          }
          if (isRemoteBrowserInputOpenedDialogError(error)) {
            return
          }
          setPaneNotice({
            kind: 'consequence',
            text: error instanceof Error ? error.message : 'Remote mouse input failed.'
          })
        }
      }
    })
  }

  const handleRemotePointerUp = (event: React.PointerEvent<HTMLImageElement>): void => {
    if (additivePressRef.current === event.pointerId) {
      additivePressRef.current = null
      event.preventDefault()
      return
    }
    const held = heldPointer.current
    if (!held || held.pointerId !== event.pointerId) {
      return
    }
    heldPointer.current = null
    const target = runtimeTarget()
    const pageId = lifecycle.tokens.remotePage
    const { token: operationToken, button } = held
    if (!target || !pageId || !isCurrentRemoteOperationToken(operationToken)) {
      return
    }
    const completed = event.type === 'pointerup' && !busy
    const point = completed ? (getRemoteImagePoint(event) ?? held.point) : held.point
    const modifiers = pointerModifiers(event, button === 'right')
    event.preventDefault()
    setPaneNotice(null)
    enqueueRemoteInput(async () => {
      if (!isCurrentRemoteOperationToken(operationToken)) {
        return
      }
      try {
        const params = { worktree: runtimeWorktree, page: pageId }
        const positioned = completed && lifecycle.supportsPositionedPointer
        if (completed && !positioned) {
          await callRuntimeRpc(
            target,
            'browser.mouseMove',
            { ...params, x: point.x, y: point.y },
            { timeoutMs: 15_000, suppressFeatureInteraction: true }
          )
          if (!isCurrentRemoteOperationToken(operationToken)) {
            return
          }
        }
        await callRuntimeRpc(
          target,
          'browser.mouseUp',
          {
            ...params,
            button,
            ...(positioned ? { x: point.x, y: point.y } : {}),
            ...(modifiers ? { modifiers } : {})
          },
          { timeoutMs: 15_000, suppressFeatureInteraction: true }
        )
        scheduleRemoteTabInfoRefresh(operationToken, 250)
        if (completed && button === 'left') {
          await readAfterUp(operationToken)
        }
      } catch (error) {
        if (isCurrentRemoteOperationToken(operationToken)) {
          if (isRemoteBrowserPageMissingError(error)) {
            closeMissingRemotePage(pageId)
            return
          }
          if (isRemoteBrowserInputOpenedDialogError(error)) {
            return
          }
          setPaneNotice({
            kind: 'consequence',
            text: error instanceof Error ? error.message : 'Remote mouse input failed.'
          })
        }
      }
    })
  }

  const {
    handleRemoteScreenshotKeyDown,
    handleRemoteScreenshotPaste,
    handleRemoteTextInput,
    sendRemoteKeyboardInput,
    runRemoteEditCommand
  } = useRemoteBrowserPageKeyboard({
    pickerAvailable,
    runtimeTarget,
    lifecycle,
    runtimeWorktree,
    enqueueRemoteInput,
    createRemoteOperationToken,
    isCurrentRemoteOperationToken,
    closeMissingRemotePage,
    scheduleRemoteTabInfoRefresh,
    setPaneNotice,
    closeForPageInput,
    readSelectAfterKey: readAfterKey
  })

  const hoverRef = useRef<LatestRemoteBrowserInput<RemoteBrowserHoverMove> | null>(null)
  useEffect(() => {
    const hover = inputQueue.latest<RemoteBrowserHoverMove>({
      perFrame: true,
      merge: (_pending, next) => next,
      send: (move) =>
        isCurrentRemoteOperationToken(move.operationToken) ? sendRemoteBrowserHover(move) : noWork
    })
    hoverRef.current = hover
    return () => {
      hover.dispose()
      hoverRef.current = null
    }
  }, [inputQueue, isCurrentRemoteOperationToken])

  const handleRemotePointerMove = (event: React.PointerEvent<HTMLImageElement>): void => {
    const target = runtimeTarget()
    const pageId = lifecycle.tokens.remotePage
    const operationToken = pageId ? createRemoteOperationToken(pageId) : null
    const point = getRemoteImagePoint(event)
    if (busy || !target || !pageId || !operationToken || !point) {
      return
    }
    const held = heldPointer.current
    if (held?.pointerId === event.pointerId && isCurrentRemoteOperationToken(held.token)) {
      held.point = point
    }
    hoverRef.current?.push({ target, worktree: runtimeWorktree, pageId, operationToken, point })
  }

  return {
    getRemoteImagePoint,
    handleRemotePointerDown,
    handleRemotePointerUp,
    handleRemotePointerMove,
    handleRemoteScreenshotKeyDown,
    handleRemoteScreenshotPaste,
    handleRemoteTextInput,
    sendRemoteKeyboardInput,
    runRemoteEditCommand,
    selectPopup
  }
}

type RemoteBrowserHoverMove = {
  target: RemoteBrowserRuntimeTarget
  worktree: string
  pageId: string
  operationToken: RemoteBrowserOperationToken
  point: { x: number; y: number }
}

const noWork = Promise.resolve()

// Hover is advisory: a dropped move is replaced by the next one, so failures stay silent.
function sendRemoteBrowserHover(move: RemoteBrowserHoverMove): Promise<void> {
  return callRuntimeRpc(
    move.target,
    'browser.mouseMove',
    { worktree: move.worktree, page: move.pageId, x: move.point.x, y: move.point.y },
    { timeoutMs: 15_000, suppressFeatureInteraction: true }
  ).then(
    () => {},
    () => {}
  )
}
