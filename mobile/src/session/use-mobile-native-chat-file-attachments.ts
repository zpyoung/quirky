import { useCallback, useMemo } from 'react'
import { z } from 'zod'
import { Buffer } from 'buffer'
import {
  CHAT_LONG_PASTE_BYTES,
  CHAT_PASTED_TEXT_MAX_BYTES,
  CHAT_PASTED_TEXT_NAME
} from '../../../src/shared/native-chat-file-attachments'
import { appendReturnedDraftText } from '../../../src/shared/returned-draft-text'
import type { PickedMobileFile } from '../platform/media-picker-contract'
import { editMobileNativeChatDraft } from './mobile-native-chat-draft-store'
import { createDurableFieldStore } from '../device-store/durable-field-store'
import { randomV4Uuid } from '../platform/random-v4-uuid'
import type { RpcClient } from '../transport/rpc-client'
import { useMediaPicker } from '../platform/media-picker'
import { uploadMobileAgentSessionAttachment } from './mobile-agent-session-attachment-upload'
import {
  uploadPickedNativeChatFiles,
  type PendingNativeChatFile
} from './mobile-native-chat-file-attachment'

type ShowToast = (message: string, durationMs?: number) => void
const storedFilesSchema = z.array(
  z.object({
    id: z.string(),
    name: z.string(),
    mime: z.string(),
    byteLength: z.number(),
    path: z.string()
  })
)

const NO_FILES: readonly PendingNativeChatFile[] = []

export type MobileNativeChatFileAttachments = {
  /** Files for the active scope (tab) only. */
  readonly files: readonly PendingNativeChatFile[]
  readonly attachFiles: () => Promise<void>
  readonly attachPastedText: (text: string) => boolean
  /** Drops these files: a removed card, or the files a send carried (one attached while it was in
   *  flight stays). */
  readonly removeFiles: (ids: readonly string[]) => void
}

/** Files attached to a structured chat, uploaded into the host's attachment store on pick. */
export function useMobileNativeChatFileAttachments(args: {
  client: RpcClient | null
  sessionId: string | null
  /** The composer surface the files belong to, so a tab switch never carries them over. */
  scopeKey: string | null
  enabled: boolean
  showToast: ShowToast
}): MobileNativeChatFileAttachments {
  const { client, sessionId, scopeKey, enabled, showToast } = args
  const fileDrafts = useMemo(
    () =>
      createDurableFieldStore({
        namespace: 'chat-files',
        empty: NO_FILES,
        decode: (value): readonly PendingNativeChatFile[] | undefined =>
          storedFilesSchema.safeParse(value).data,
        encode: (files) => {
          const uploaded = files.filter((file) => file.path !== null)
          return uploaded.length ? uploaded : null
        }
      }),
    []
  )
  const picker = useMediaPicker()
  const files = fileDrafts.useValue(scopeKey)
  const updateScope = fileDrafts.update

  const upload = useCallback(
    async (picked: AsyncIterable<PickedMobileFile>, restoreText?: string): Promise<void> => {
      const scope = scopeKey
      if (!client || !sessionId || !scope || !enabled) {
        return
      }
      await uploadPickedNativeChatFiles({
        picked,
        upload: (file) =>
          uploadMobileAgentSessionAttachment(client, {
            sessionId,
            name: file.name,
            base64: file.base64
          }),
        nextId: randomV4Uuid,
        onPicked: (file) => updateScope(scope, (current) => [...current, file]),
        onStored: (id, stored) =>
          updateScope(scope, (current) =>
            current.map((file) =>
              file.id === id ? { ...file, name: stored.name, path: stored.path } : file
            )
          ),
        onFailed: (id) => updateScope(scope, (current) => current.filter((file) => file.id !== id)),
        onError: (message) => {
          if (restoreText !== undefined) {
            editMobileNativeChatDraft(scope, (draft) => appendReturnedDraftText(draft, restoreText))
          }
          showToast(message)
        }
      })
    },
    [client, enabled, scopeKey, sessionId, showToast, updateScope]
  )

  const attachFiles = useCallback(async (): Promise<void> => {
    if (client && sessionId && scopeKey && enabled) {
      await upload(picker.pickFiles())
    }
  }, [client, enabled, picker, scopeKey, sessionId, upload])

  const attachPastedText = useCallback(
    (text: string): boolean => {
      if (!client || !sessionId || !scopeKey || !enabled) {
        return false
      }
      const byteLength = Buffer.byteLength(text)
      if (byteLength < CHAT_LONG_PASTE_BYTES || byteLength > CHAT_PASTED_TEXT_MAX_BYTES) {
        return false
      }
      async function* pastedFile() {
        yield {
          name: CHAT_PASTED_TEXT_NAME,
          mime: 'text/plain',
          byteLength,
          base64: Buffer.from(text).toString('base64')
        }
      }
      void upload(pastedFile(), text)
      return true
    },
    [client, enabled, scopeKey, sessionId, upload]
  )

  const removeFiles = useCallback(
    (ids: readonly string[]) => {
      if (scopeKey) {
        const removed = new Set(ids)
        updateScope(scopeKey, (current) => current.filter((file) => !removed.has(file.id)), true)
      }
    },
    [scopeKey, updateScope]
  )

  return { files, attachFiles, attachPastedText, removeFiles }
}
