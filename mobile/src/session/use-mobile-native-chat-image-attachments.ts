import { useCallback, useMemo, useRef } from 'react'
import { z } from 'zod'
import { createDurableFieldStore } from '../device-store/durable-field-store'
import { buildAgentTuiClearInputForText } from '../../../src/shared/agent-tui-input-clear'
import type { RpcClient } from '../transport/rpc-client'
import type { ConnectionState } from '../transport/types'
import {
  appendPendingNativeChatImages,
  type PendingNativeChatImage
} from './mobile-native-chat-image-attachment'
import {
  MOBILE_NATIVE_CHAT_IMAGE_SETTLE_MS,
  pasteMobileNativeChatImagePaths
} from './mobile-native-chat-image-send'
import {
  openMobileNativeChatSendBudget,
  type MobileNativeChatSendOutcome
} from './mobile-native-chat-send'
import {
  clearMobileNativeChatInputStale,
  healMobileNativeChatStaleInput,
  isMobileNativeChatInputStale,
  markMobileNativeChatInputStale
} from './mobile-native-chat-stale-input'
import {
  acquireMobileNativeChatTerminalWrite,
  releaseMobileNativeChatTerminalWrite
} from './mobile-native-chat-terminal-write-lock'
import {
  useMobileNativeChatImageUpload,
  type MobileNativeChatImageSource
} from './use-mobile-native-chat-image-upload'
import type { PendingNativeChatFile } from './mobile-native-chat-file-attachment'
import type { StructuredMobileSendAttachment } from './use-mobile-structured-send-with-outcome'
import type { MobileChatFollowUpIntent } from './mobile-native-chat-follow-up-preference'

type CurrentRef<T> = { readonly current: T }
type ShowToast = (message: string, durationMs?: number) => void

type Args = {
  readonly agent?: string | null
  readonly client: RpcClient | null
  readonly activeHandleRef: CurrentRef<string | null>
  readonly deviceTokenRef: CurrentRef<string | null>
  readonly getActiveWorktreeConnectionId: () => Promise<string | null>
  readonly connState: ConnectionState
  /** Identity of the active composer surface (same key shape as the drafts hook):
   *  chips are scoped to the tab that picked them, so a tab switch cannot ride
   *  one tab's image into another tab's terminal. Null disables attaching. */
  readonly scopeKey: string | null
  /** The native-chat input lease is ready — same gate `handleNativeChatSend` uses. */
  readonly enabled: boolean
  readonly queueOffline?: boolean
  readonly showToast: ShowToast
  /** Send failures go to the composer's inline banner, not the toast — the same
   *  channel the controller's own rejections use, so one failure paints once. */
  readonly onSendError: (message: string) => void
  /** The plain text send (controller.handleNativeChatSendWithOutcome); wrapped so
   *  images ride along. The optional URIs drive the optimistic echo's thumbnails.
   *  Must preserve 'unknown': after a successful paste, an ambiguously-delivered
   *  text+Enter may have left the image on the input line, which needs healing.
   *  Accepts this action's budget so the text body draws from what the paste left
   *  rather than opening a second one, and its press time, which the echo shows. */
  readonly baseSend: (
    text: string,
    imagePreviewUris?: string[],
    deadline?: number,
    attachments?: readonly StructuredMobileSendAttachment[],
    sentAt?: number,
    intent?: MobileChatFollowUpIntent
  ) => Promise<MobileNativeChatSendOutcome>
  /** Structured sessions send attachments without the terminal paste path. */
  readonly structuredNativeChat: boolean
  /** A structured chat's stored files ride the next send beside its images. */
  readonly files?: readonly PendingNativeChatFile[]
  /** Drops the files a send carried once the host took it. */
  readonly onFilesSent?: (ids: readonly string[]) => void
  /** Launch-context text parked on the agent's TUI input line, or null. The
   *  paste's leading clear must cover every line of it, or the draft's earlier
   *  lines survive and ride along with the image. */
  readonly readSeededLaunchDraft: () => string | null
  readonly onAttachSuccess?: () => void
  readonly onError?: () => void
  // Injected so the settle between image paste and submit is instant in tests.
  readonly sleep?: (ms: number) => Promise<void>
}

export type MobileNativeChatImageAttachments = {
  /** Pending chips for the active scope (tab) only. */
  readonly attachments: PendingNativeChatImage[]
  readonly isAttaching: boolean
  readonly attachImage: (source: MobileNativeChatImageSource) => Promise<void>
  readonly removeAttachment: (id: string) => void
  /** Ride any pending images along with `text`, then submit; clears the sent
   *  chips (and only those) once the send is accepted. */
  readonly sendNativeChat: (text: string, intent?: MobileChatFollowUpIntent) => Promise<boolean>
}

const NO_FILES: readonly PendingNativeChatFile[] = []
const NO_NATIVE_CHAT_IMAGE_ATTACHMENTS: PendingNativeChatImage[] = []
const storedImagesSchema = z.array(
  z.object({
    id: z.string(),
    path: z.string(),
    previewUri: z.string()
  })
)

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))

export function useMobileNativeChatImageAttachments({
  client,
  agent,
  activeHandleRef,
  deviceTokenRef,
  getActiveWorktreeConnectionId,
  connState,
  scopeKey,
  enabled,
  showToast,
  onSendError,
  baseSend,
  structuredNativeChat,
  files = NO_FILES,
  onFilesSent,
  queueOffline = false,
  readSeededLaunchDraft,
  onAttachSuccess,
  onError,
  sleep = defaultSleep
}: Args): MobileNativeChatImageAttachments {
  const imageDrafts = useMemo(
    () =>
      createDurableFieldStore({
        namespace: 'chat-images',
        empty: NO_NATIVE_CHAT_IMAGE_ATTACHMENTS,
        decode: (value) => storedImagesSchema.safeParse(value).data,
        encode: (images) => (images.length ? images : null)
      }),
    []
  )
  const idCounter = useRef(0)
  const attachments = imageDrafts.useValue(scopeKey)

  const addUploadedImages = useCallback(
    (scope: string, uploadedImages: Omit<PendingNativeChatImage, 'id'>[]) => {
      imageDrafts.update(scope, (previous) => {
        for (const image of previous) {
          idCounter.current = Math.max(idCounter.current, Number(image.id.slice(4)) || 0)
        }
        return appendPendingNativeChatImages(previous, uploadedImages, idCounter)
      })
    },
    [imageDrafts]
  )

  const { attachImage, isAttaching } = useMobileNativeChatImageUpload({
    client,
    activeHandleRef,
    getActiveWorktreeConnectionId,
    connState,
    scopeKey,
    structuredNativeChat,
    showToast,
    onImagesUploaded: addUploadedImages,
    onAttachSuccess,
    onError
  })

  const removeAttachment = useCallback(
    (id: string): void => {
      const scope = scopeKey
      if (!scope) {
        return
      }
      imageDrafts.update(
        scope,
        (previous) => previous.filter((attachment) => attachment.id !== id),
        true
      )
    },
    [imageDrafts, scopeKey]
  )

  const sendNativeChat = useCallback(
    async (text: string, intent?: MobileChatFollowUpIntent): Promise<boolean> => {
      // Serialize clear/paste/submit ownership per terminal while allowing other
      // tabs to send. Shared with the prompt-card writes (answer/permission), so
      // a card tap can't interleave into a mid-flight paste sequence either.
      const operationTerminal = activeHandleRef.current
      if (operationTerminal && !acquireMobileNativeChatTerminalWrite(operationTerminal)) {
        onError?.()
        onSendError('Message not sent')
        return false
      }
      // One budget for the whole user action. The paste loop, the settle, and the
      // text body that follows are a single send from the composer's point of view;
      // opening a budget per leg let `sending` run to twice the stated ceiling.
      const deadline = openMobileNativeChatSendBudget()
      // Desktop times a sent message at the press; the paste or heal below can take seconds.
      const sentAt = Date.now()
      try {
        const scope = scopeKey
        const pendingImages = attachments
        // Only stored files: one still uploading holds Send in the composer.
        const storedFiles = structuredNativeChat
          ? files.flatMap((file) =>
              file.path === null ? [] : [{ kind: 'file' as const, id: file.id, path: file.path }]
            )
          : []
        if (
          (structuredNativeChat || queueOffline) &&
          pendingImages.length + storedFiles.length > 0 &&
          scope
        ) {
          if (connState === 'connected' ? !client || !enabled : !queueOffline) {
            onError?.()
            onSendError('Message not sent (disconnected)')
            return false
          }
          const previews = pendingImages.map((attachment) => attachment.previewUri)
          const writingAttachments = [...pendingImages, ...storedFiles]
          const outcome = await (intent
            ? baseSend(text, previews, deadline, writingAttachments, sentAt, intent)
            : baseSend(text, previews, deadline, writingAttachments))
          if (outcome !== 'rejected') {
            const sentIds = new Set(pendingImages.map((attachment) => attachment.id))
            imageDrafts.update(
              scope,
              (previous) => previous.filter((attachment) => !sentIds.has(attachment.id)),
              true
            )
            onFilesSent?.(storedFiles.map((file) => file.id))
          }
          return outcome !== 'rejected'
        }
        if (pendingImages.length === 0 || !scope) {
          // Heal a previously failed paste: a text-only send to that terminal would
          // otherwise glue the stale image paste onto this message. Best-effort —
          // on failure the marker stays set and the text must not be submitted.
          const staleTerminal = activeHandleRef.current
          if (
            (!queueOffline || connState === 'connected') &&
            staleTerminal &&
            isMobileNativeChatInputStale(staleTerminal)
          ) {
            // Why: the heal is itself a terminal.send, so without the input lease it
            // can only be rejected — which used to latch the marker and fail every
            // later send with a bare "Message not sent" (#10681). Gate it like the
            // image path; the heal retries once the lease is back.
            if (!client || !enabled || connState !== 'connected') {
              onError?.()
              onSendError('Message not sent (disconnected)')
              return false
            }
            const healed = await healMobileNativeChatStaleInput({
              client,
              terminal: staleTerminal,
              deviceToken: deviceTokenRef.current,
              deadline
            })
            // A tab switch during the clear would send this text to a terminal the
            // clear never touched, so abort rather than reroute it.
            if (!healed || activeHandleRef.current !== staleTerminal) {
              onError?.()
              onSendError('Message not sent')
              return false
            }
          }
          // Text-only sends paste nothing first, so 'unknown' leaves no stale input.
          return (
            (await baseSend(
              text,
              undefined,
              deadline,
              undefined,
              sentAt,
              ...(intent ? ([intent] as const) : [])
            )) !== 'rejected'
          )
        }
        const handle = activeHandleRef.current
        if (!client || !handle || !enabled || connState !== 'connected') {
          onError?.()
          // Mirror the text path's failure surface (the base send is never reached).
          onSendError('Message not sent (disconnected)')
          return false
        }
        try {
          const seededLaunchDraft = readSeededLaunchDraft()
          const pasted = await pasteMobileNativeChatImagePaths({
            client,
            terminal: handle,
            agent,
            deviceToken: deviceTokenRef.current,
            imagePaths: pendingImages.map((attachment) => attachment.path),
            followedByText: text.trim().length > 0,
            deadline,
            ...(seededLaunchDraft
              ? { clearInput: buildAgentTuiClearInputForText(seededLaunchDraft) }
              : {})
          })
          if (!pasted) {
            // Keep the chips so the user can retry; the failed paste never submitted.
            markMobileNativeChatInputStale(handle)
            onError?.()
            onSendError('Message not sent')
            return false
          }
          // The paste's leading Ctrl+U cleared any earlier stale input in `handle`.
          clearMobileNativeChatInputStale(handle)
          // Let the TUI absorb the image paste before the text + Enter follow. The
          // preview URIs ride along to baseSend so the sent bubble shows the photo
          // immediately (empty text still submits a bare Enter through baseSend).
          await sleep(MOBILE_NATIVE_CHAT_IMAGE_SETTLE_MS)
          // The settle is deliberate pacing, not transport latency — credit it back
          // so a shared budget doesn't charge the text body for the TUI's beat.
          const textDeadline = deadline + MOBILE_NATIVE_CHAT_IMAGE_SETTLE_MS
          // The paste above targeted `handle`; a tab switch during the settle would
          // route the text + Enter to a different terminal than the images. Abort —
          // the chips keep their scope and a retry's Ctrl+U clears the stale paste.
          if (activeHandleRef.current !== handle) {
            markMobileNativeChatInputStale(handle)
            onError?.()
            onSendError('Message not sent')
            return false
          }
          const outcome = await baseSend(
            text,
            pendingImages.map((attachment) => attachment.previewUri),
            textDeadline,
            undefined,
            sentAt
          )
          if (outcome !== 'accepted') {
            // 'rejected' leaves the pasted image path on this input line; 'unknown'
            // may have lost the text+Enter AFTER the paste landed, orphaning the
            // image onto whatever is sent next (#10228) — both must heal first.
            markMobileNativeChatInputStale(handle)
          }
          if (outcome !== 'rejected') {
            // Drop only what rode along — a chip attached while this send was in
            // flight keeps waiting for its own send. 'unknown' clears too: the
            // send usually DID land, and a kept chip would double-send the image.
            const sentIds = new Set(pendingImages.map((attachment) => attachment.id))
            imageDrafts.update(
              scope,
              (previous) => previous.filter((attachment) => !sentIds.has(attachment.id)),
              true
            )
          }
          return outcome !== 'rejected'
        } catch {
          // A thrown paste/send (network/RPC) keeps the chips and honors the
          // Promise<boolean> contract instead of rejecting. Retry-safe: the next
          // attempt's leading Ctrl+U clears whatever fraction of the paste landed.
          markMobileNativeChatInputStale(handle)
          onError?.()
          onSendError('Message not sent')
          return false
        }
      } finally {
        if (operationTerminal) {
          releaseMobileNativeChatTerminalWrite(operationTerminal)
        }
      }
    },
    [
      activeHandleRef,
      attachments,
      imageDrafts,
      baseSend,
      client,
      connState,
      agent,
      deviceTokenRef,
      enabled,
      queueOffline,
      files,
      onError,
      onFilesSent,
      onSendError,
      readSeededLaunchDraft,
      scopeKey,
      sleep
    ]
  )

  return { attachments, isAttaching, attachImage, removeAttachment, sendNativeChat }
}
