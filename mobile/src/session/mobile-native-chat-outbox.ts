import { z } from 'zod'
import { createDeviceDraft } from '../device-store/device-draft'
import { deviceRowKey } from '../device-store/device-rows'
import { randomV4Uuid } from '../platform/random-v4-uuid'

const messageSchema = z.object({
  id: z.string(),
  text: z.string(),
  prefix: z.string().optional(),
  state: z.enum(['waiting', 'paused', 'uncertain']),
  sessionId: z.string().nullable(),
  tail: z.string().nullable(),
  attachments: z
    .array(
      z.union([
        z.object({ kind: z.literal('file'), id: z.string().optional(), path: z.string() }),
        z.object({
          kind: z.literal('image').optional(),
          id: z.string().optional(),
          path: z.string(),
          previewUri: z.string()
        })
      ])
    )
    .optional()
})

export type MobileChatOutboxMessage = z.infer<typeof messageSchema>
export const chatDraftSnapshotSchema = z.object({
  text: z.string(),
  outbox: z.array(messageSchema).optional()
})

export const NO_CHAT_OUTBOX: readonly MobileChatOutboxMessage[] = []

export function newChatOutboxMessage(
  fields: Omit<MobileChatOutboxMessage, 'id' | 'tail'>
): MobileChatOutboxMessage {
  // Keep the persisted field so older OTA pages can still restore these entries.
  return { ...fields, id: randomV4Uuid(), tail: null }
}

export function createChatDraftStorage(
  key: string,
  args: {
    snapshot: () => z.infer<typeof chatDraftSnapshotSchema> | null
    restore: (value: z.infer<typeof chatDraftSnapshotSchema>) => void
  }
) {
  return createDeviceDraft({
    hostId: key.split('\0', 1)[0] ?? '',
    key: deviceRowKey('chat-draft', key),
    snapshot: args.snapshot,
    restore(value) {
      const decoded = chatDraftSnapshotSchema.safeParse(value)
      if (decoded.success) {
        args.restore(decoded.data)
      }
    }
  })
}
