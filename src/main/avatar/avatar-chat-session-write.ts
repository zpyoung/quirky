import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  structuredAgentSessionPayloadFingerprint,
  createStructuredAgentSessionOperationId
} from '../../shared/structured-agent-session-mutation'
import { AvatarItemActionError, type AvatarItemActionRunner } from './avatar-item-action-errors'

function fail(reason: string, message: string): never {
  throw new AvatarItemActionError(reason, message)
}

const CHAT_PAGE = z.looseObject({
  fence: z.number().int().positive().optional(),
  hasOlder: z.boolean().optional(),
  window: z
    .looseObject({
      nextCursor: z.looseObject({ epoch: z.string(), sequence: z.number().int().nonnegative() })
    })
    .optional(),
  items: z.array(
    z.looseObject({
      itemId: z.string(),
      revision: z.number().int().positive(),
      body: z.looseObject({
        kind: z.string(),
        resolution: z.looseObject({ state: z.string() }).optional()
      })
    })
  )
})
/** `agentSession.history`'s answer; a reset (`ok: false`) is not a page to write against. */
const CHAT_HISTORY_RESULT = z.looseObject({ ok: z.literal(true), page: CHAT_PAGE })
const CHAT_WRITE_RESULT = z.looseObject({
  ok: z.boolean(),
  refusal: z.looseObject({ message: z.string().optional() }).optional()
})
const CHAT_PAGE_LIMIT = 200

type ChatPage = z.infer<typeof CHAT_PAGE>
type ChatRow = ChatPage['items'][number]

/** Walks history backward from the newest page until the named row turns up or history runs out. */
async function findChatPrompt(
  run: AvatarItemActionRunner,
  hostId: string,
  sessionId: string,
  newest: ChatPage,
  itemId: string
): Promise<ChatRow | undefined> {
  let page = newest
  for (;;) {
    const row = page.items.find((candidate) => candidate.itemId === itemId)
    if (row !== undefined || page.hasOlder !== true || page.window === undefined) {
      return row
    }
    const older = CHAT_HISTORY_RESULT.safeParse(
      await run(hostId, 'agentSession.history', {
        sessionId,
        direction: 'before',
        cursor: page.window.nextCursor,
        limit: CHAT_PAGE_LIMIT
      })
    )
    if (!older.success) {
      fail('chat-unreadable', `Couldn't read chat ${sessionId}.`)
    }
    page = older.data.page
  }
}

/**
 * Sends one fenced mutation to a chat on its host, as the chat's own client would: it reads the
 * session's current fence and the prompt it names from the tail of its history, and signs the
 * fields the way every client does so the host accepts the write.
 */
export async function writeChatSession(
  run: AvatarItemActionRunner,
  hostId: string,
  sessionId: string,
  write: {
    method: string
    fingerprintMethod: string
    fields: Record<string, unknown>
    /** The pending prompt the write answers; its current revision joins the signed fields. */
    prompt?: { itemId: string; kinds: readonly string[] }
  }
): Promise<void> {
  const history = CHAT_HISTORY_RESULT.safeParse(
    await run(hostId, 'agentSession.history', {
      sessionId,
      direction: 'tail',
      limit: CHAT_PAGE_LIMIT
    })
  )
  if (!history.success || history.data.page.fence === undefined) {
    fail('chat-unreadable', `Couldn't read chat ${sessionId}.`)
  }
  const page = history.data.page
  const fence = history.data.page.fence
  let fields = write.fields
  let fingerprintMethod = write.fingerprintMethod
  if (write.prompt !== undefined) {
    const { itemId, kinds } = write.prompt
    const prompt = await findChatPrompt(run, hostId, sessionId, page, itemId)
    if (
      prompt === undefined ||
      !kinds.includes(prompt.body.kind) ||
      prompt.body.resolution?.state !== 'pending'
    ) {
      fail('prompt-gone', 'That prompt is no longer waiting.')
    }
    fields = { ...fields, itemId, expectedRevision: prompt.revision }
    fingerprintMethod = `${fingerprintMethod}:${prompt.body.kind}`
  }
  const result = CHAT_WRITE_RESULT.safeParse(
    await run(hostId, write.method, {
      envelope: {
        sessionId,
        clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
        expectedRuntimeFence: fence,
        payloadFingerprint: structuredAgentSessionPayloadFingerprint({
          method: fingerprintMethod,
          sessionId,
          fields
        })
      },
      ...fields
    })
  )
  if (!result.success || !result.data.ok) {
    fail(
      'chat-refused',
      (result.success ? result.data.refusal?.message : undefined) ?? 'The chat refused the answer.'
    )
  }
}
