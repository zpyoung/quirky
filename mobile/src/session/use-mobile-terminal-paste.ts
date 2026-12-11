import { separateImagePasteFromFollowingText } from '../../../src/shared/image-paste-following-text'
import {
  BRACKETED_PASTE_END,
  normalizeTerminalPasteLineEndings,
  wrapTerminalBracketedPasteText
} from '../../../src/shared/terminal-bracketed-paste-text'
import {
  isTerminalInputTooLargeWithYield,
  iterateTerminalInputChunks
} from '../../../src/shared/terminal-input'
import { reportWorkerTerminalUserInput } from '../terminal/worker-terminal-takeover-report'
import { useCallback, useRef, type RefObject } from 'react'
import type { SendMobileTerminalInput } from '../terminal/mobile-terminal-input-sender'
import { TERMINAL_INPUT_SEND_OPTIONS } from '../terminal/terminal-send-request'
import { useClipboardReader } from '../platform/clipboard'
import type { TerminalModes } from '../terminal/terminal-webview-contract'
import type { RpcClient } from '../transport/rpc-client'
import type { ConnectionState } from '../transport/types'
import {
  buildMobileImagePastePayload,
  prepareMobileClipboardImageBase64,
  saveMobileClipboardImageAsTempFile
} from './mobile-clipboard-image'
import { resizeMobileClipboardImage } from './mobile-clipboard-image-resize'

const PASTE_SEND_CHUNK_BYTES = 64 * 1024
const WEB_TERMINAL_CLIPBOARD_IMAGE_LONG_EDGE = 2000

// Match xterm's paste(): newlines become CR, and DECSET 2004 frames the text with ESC made inert.
function buildMobileTerminalClipboardTextPayload(
  text: string,
  modes: TerminalModes | undefined
): string {
  return modes?.bracketedPasteMode === true
    ? wrapTerminalBracketedPasteText(text)
    : normalizeTerminalPasteLineEndings(text)
}

function* mobilePasteChunks(payload: string, bracketed: boolean): Generator<string> {
  if (!bracketed) {
    yield* iterateTerminalInputChunks(payload, PASTE_SEND_CHUNK_BYTES)
    return
  }
  // Only the final request carries the end marker.
  const chunks = iterateTerminalInputChunks(
    payload.slice(0, -BRACKETED_PASTE_END.length),
    PASTE_SEND_CHUNK_BYTES - BRACKETED_PASTE_END.length
  )
  for (let chunk = chunks.next(); !chunk.done;) {
    const next = chunks.next()
    yield next.done ? chunk.value + BRACKETED_PASTE_END : chunk.value
    chunk = next
  }
}

type UseMobileTerminalPasteOptions = {
  readonly agent?: string | null
  readonly activeHandle: string | null
  readonly activeHandleRef: RefObject<string | null>
  readonly activeSessionTabTypeRef: RefObject<string | null>
  readonly canSend: boolean
  readonly client: RpcClient | null
  readonly clientRef: RefObject<RpcClient | null>
  readonly connState: ConnectionState
  readonly connStateRef: RefObject<ConnectionState>
  readonly deviceTokenRef: RefObject<string | null>
  readonly flushPendingLiveInputBeforeExternalSend: (handle: string) => Promise<boolean>
  readonly getActiveWorktreeConnectionId: () => Promise<string | null>
  readonly onError: () => void
  readonly onSuccess: () => void
  readonly ptyModesRef: RefObject<Map<string, TerminalModes>>
  readonly refreshCanPaste: () => void
  readonly sendTerminalUserInput: SendMobileTerminalInput
  readonly showToast: (message: string, durationMs?: number) => void
}

export function useMobileTerminalPaste({
  activeHandle,
  agent,
  activeHandleRef,
  activeSessionTabTypeRef,
  canSend,
  client,
  clientRef,
  connState: _connState,
  connStateRef,
  deviceTokenRef,
  flushPendingLiveInputBeforeExternalSend,
  getActiveWorktreeConnectionId,
  onError,
  onSuccess,
  ptyModesRef,
  refreshCanPaste,
  sendTerminalUserInput,
  showToast
}: UseMobileTerminalPasteOptions): (historyText?: string) => Promise<void> {
  // The pasteboard through the seam, both halves: text is `native.clipboard.read` on the page and
  // an image is `native.media.pick { source: 'clipboard' }`, never an inline value, because a
  // clipboard image reaches 24 MiB of base64 against an 8 MiB reply ceiling.
  const clipboard = useClipboardReader()
  const pasteRunning = useRef(false)
  return useCallback(
    async (historyText?: string) => {
      if (!client || !activeHandle || !canSend) {
        return
      }
      if (pasteRunning.current) {
        onError()
        showToast('A paste is already in progress.', 1500)
        return
      }
      pasteRunning.current = true
      const targetHandle = activeHandle
      const deviceToken = deviceTokenRef.current
      const generation = client.getGeneration?.()
      const lastConnectedAt = client.getLastConnectedAt()
      const sameConnection = () =>
        clientRef.current === client &&
        connStateRef.current === 'connected' &&
        client.getState() === 'connected' &&
        client.getGeneration?.() === generation &&
        client.getLastConnectedAt() === lastConnectedAt
      const sameTerminal = () =>
        activeHandleRef.current === targetHandle && activeSessionTabTypeRef.current === 'terminal'
      const sameOwner = () => sameConnection() && deviceTokenRef.current === deviceToken
      try {
        const text = historyText ?? (await clipboard.readText())
        let payload: string
        let bracketed = false
        if (text.length > 0 || historyText !== undefined) {
          const modes = ptyModesRef.current.get(targetHandle)
          bracketed = modes?.bracketedPasteMode === true
          payload = buildMobileTerminalClipboardTextPayload(text, modes)
        } else {
          const image = await clipboard.readImage()
          if (!image) {
            // Why: null is also iOS refusing the read ("Don't Allow Paste") or an image it cannot decode.
            onError()
            showToast("Couldn't read the clipboard", 1500)
            refreshCanPaste()
            return
          }
          const connectionId = await getActiveWorktreeConnectionId()
          const base64 = await prepareMobileClipboardImageBase64(
            image,
            resizeMobileClipboardImage,
            undefined,
            typeof document === 'undefined' ? undefined : WEB_TERMINAL_CLIPBOARD_IMAGE_LONG_EDGE
          )
          const imagePath = await saveMobileClipboardImageAsTempFile(client, base64, {
            connectionId
          })
          payload = separateImagePasteFromFollowingText(
            buildMobileImagePastePayload(imagePath, agent),
            true
          )
        }

        if (await isTerminalInputTooLargeWithYield(payload)) {
          onError()
          showToast('Paste is too large.', 1500)
          return
        }
        const flushedPendingInput =
          sameOwner() &&
          sameTerminal() &&
          (await flushPendingLiveInputBeforeExternalSend(targetHandle))
        if (!sameOwner()) {
          onError()
          showToast('Paste failed (disconnected)', 1500)
          return
        }
        if (!sameTerminal()) {
          onError()
          showToast('Paste canceled (terminal changed)', 1500)
          return
        }
        if (!flushedPendingInput) {
          onError()
          showToast('Paste failed', 1500)
          return
        }
        const streamKey = bracketed ? {} : undefined
        const sendChunk = (chunk: string, cleanup = false) =>
          sendTerminalUserInput(
            client,
            {
              terminal: targetHandle,
              text: chunk,
              enter: false,
              ...(deviceToken ? { client: { id: deviceToken, type: 'mobile' as const } } : {})
            },
            TERMINAL_INPUT_SEND_OPTIONS,
            {
              isCurrent: () => sameOwner() && (cleanup || sameTerminal()),
              ...(streamKey && { stream: { key: streamKey, requireOrdered: cleanup } })
            }
          )
        let sent = false
        for (const chunk of mobilePasteChunks(payload, bracketed)) {
          const sentOnCurrentOwner = sameOwner() && sameTerminal()
          const delivery = sentOnCurrentOwner ? await sendChunk(chunk) : 'refused'
          const result = delivery === 'accepted' && !sameOwner() ? 'unconfirmed' : delivery
          if (result !== 'accepted') {
            const mayHaveSent = sent || result === 'unconfirmed'
            const mayHaveClosedPaste =
              result === 'unconfirmed' && chunk.endsWith(BRACKETED_PASTE_END)
            if (bracketed && sent && !mayHaveClosedPaste && sameOwner()) {
              await sendChunk(BRACKETED_PASTE_END, true)
            }
            onError()
            showToast(
              mayHaveSent
                ? 'Paste interrupted. Some text may have reached the terminal.'
                : sameConnection()
                  ? 'Paste failed'
                  : 'Paste failed (disconnected)',
              1500
            )
            return
          }
          sent = true
        }
        if (sent) {
          reportWorkerTerminalUserInput(client, targetHandle)
        }
        onSuccess()
        refreshCanPaste()
      } catch (e) {
        onError()
        const err = e as { name?: string; message?: string }
        const isDisconnected = !sameConnection()
        // eslint-disable-next-line no-console
        console.warn('[mobile-clip] paste failed', { name: err.name, message: err.message })
        if (isDisconnected) {
          showToast('Paste failed (disconnected)', 1500)
        } else if (err.message === 'Clipboard image is too large') {
          showToast('Image too large to paste', 1500)
        } else if (e instanceof Error && 'reason' in e && e.reason === 'reply-too-large') {
          showToast('Paste is too large for the clipboard connection.', 1500)
        } else {
          showToast('Paste failed', 1500)
        }
      } finally {
        pasteRunning.current = false
      }
    },
    [
      activeHandle,
      agent,
      activeHandleRef,
      activeSessionTabTypeRef,
      canSend,
      client,
      clientRef,
      clipboard,
      connStateRef,
      deviceTokenRef,
      flushPendingLiveInputBeforeExternalSend,
      getActiveWorktreeConnectionId,
      onError,
      onSuccess,
      ptyModesRef,
      refreshCanPaste,
      sendTerminalUserInput,
      showToast
    ]
  )
}
