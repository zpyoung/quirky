import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'

const start = z.strictObject({
  operationId: z.string(),
  projectKey: z.string(),
  workspaceId: z.string(),
  agent: z.string(),
  model: z.string(),
  effort: z.string(),
  title: z.string(),
  prompt: z.string(),
  limits: z.strictObject({ costMicros: z.number().int().positive(), activeMs: z.number() }),
  access: z.literal('read-only')
})
export type FakeChat = {
  sessionId: string
  request: z.infer<typeof start>
  /** The folder it starts in, and what was there. */
  directory: string
  files: string[]
  change: string
  startedAt: number
  stops: number
}

/** The host gives the text of a reply only in a call of its own. */
const looked = z.looseObject({
  found: z.boolean(),
  reply: z.record(z.string(), z.unknown()).nullish()
})

const FULL_COST = { micros: 250_000, currency: 'USD', quality: 'estimated', isComplete: true }
const iso = (at: number) => new Date(at).toISOString()

/** An idle chat whose whole reply is `text`, written in 30 seconds. */
export const answered = (chat: FakeChat, text: string) => ({
  found: true,
  state: 'idle',
  agentEnded: false,
  startedAt: iso(chat.startedAt),
  endedAt: null,
  model: null as string | null,
  permissionMode: 'default',
  cost: FULL_COST,
  limits: {
    costMicros: chat.request.limits.costMicros,
    costEnforcement: 'between-replies',
    deadlineAt: iso(chat.startedAt + chat.request.limits.activeMs),
    endedBy: null,
    overrunMicros: null
  },
  hasOtherMessages: false,
  reply: {
    operationId: chat.request.operationId as string | null,
    text,
    isComplete: true,
    outcome: 'completed',
    finishedAt: iso(chat.startedAt + 30_000) as string | null,
    model: chat.request.model as string | null
  }
})

/** The host side of read-only chats: what it was asked, and answers that a test writes. */
export function reviewerChatHost(root: string, read: (chat: FakeChat) => object) {
  const chats: FakeChat[] = []
  const host = {
    chats,
    read,
    access: {
      isolated: true,
      readOnlyTools: ['Read', 'Grep', 'Glob'],
      filesOutsideWorkspace: 'not-denied',
      reason: null as string | null
    },
    /** Runs once a chat exists and before anyone hears of it. */
    beforeAnswer: () => {},
    promptDelivered: (_chat: FakeChat) => true,
    stop: (_chat: FakeChat) => {},
    workspaces: {
      createFolder: async ({ name }: { name: string }) => {
        const path = join(root, 'plugin-workspaces', name)
        mkdirSync(path, { recursive: true })
        return { status: 'created', workspaceId: `folder:${name}`, hostId: 'local', path }
      }
    },
    sessions: {
      accessSupport: async () => host.access,
      startChat: async (input: unknown) => {
        const request = start.parse(input)
        const known = chats.find((chat) => chat.request.operationId === request.operationId)
        if (known && JSON.stringify(known.request) !== JSON.stringify(request)) {
          return { status: 'refused', code: 'operation_reused', reason: 'Other settings.' }
        }
        const directory = join(
          root,
          'plugin-workspaces',
          request.workspaceId.replace('folder:', '')
        )
        if (!existsSync(directory) || request.prompt.startsWith('/')) {
          return { status: 'refused', code: 'launch_failed', reason: 'It cannot start.' }
        }
        const chat = known ?? {
          sessionId: `chat-${chats.length + 1}`,
          request,
          directory,
          files: readdirSync(directory).toSorted(),
          change: readFileSync(join(directory, 'change.diff'), 'utf8'),
          startedAt: Date.now(),
          stops: 0
        }
        if (!known) {
          chats.push(chat)
        }
        host.beforeAnswer()
        return {
          status: 'started',
          sessionId: chat.sessionId,
          agent: request.agent,
          model: request.model,
          startedAt: iso(chat.startedAt),
          ...(!host.promptDelivered(chat) && { promptDelivered: false })
        }
      },
      readChat: async ({ sessionId }: { sessionId: string }) => {
        const { reply, ...chat } = looked.parse(host.read(find(sessionId)))
        const { text: _, ...newestTurn } = reply ?? {}
        return { ...chat, newestTurn: reply && newestTurn }
      },
      readReply: async ({ sessionId }: { sessionId: string }) => {
        const { found, reply = null } = looked.parse(host.read(find(sessionId)))
        return found ? { found, reply } : { found }
      },
      stop: async ({ sessionId }: { sessionId: string }) => {
        const chat = find(sessionId)
        host.stop(chat)
        chat.stops += 1
        return { status: 'stopped' }
      }
    }
  }
  const find = (sessionId: string) => {
    const chat = chats.find((item) => item.sessionId === sessionId)
    if (!chat) {
      throw new Error(`No chat ${sessionId}`)
    }
    return chat
  }
  return host
}
