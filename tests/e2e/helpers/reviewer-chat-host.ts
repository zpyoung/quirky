import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import type { SessionAccessSupportResult } from '../../../src/shared/plugins/session-access'
import {
  sessionReadChatResult,
  sessionReadReplyResult,
  sessionStartChatParams,
  sessionStartChatResult
} from '../../../src/shared/plugins/session-chats'

export type FakeChat = {
  sessionId: string
  request: z.infer<typeof sessionStartChatParams>
  /** The folder it starts in, and what was there. */
  directory: string
  files: string[]
  change: string
  startedAt: number
  stops: number
}

/** What a test says about a chat. The host gives the end of a reply in a call of its own. */
const looked = z.looseObject({
  found: z.boolean(),
  reply: z.looseObject({}).nullish()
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
  model: null,
  permissionMode: 'default',
  cost: FULL_COST,
  limits: {
    costMicros: chat.request.limits?.costMicros ?? null,
    costEnforcement: 'between-replies',
    deadlineAt: chat.startedAt + (chat.request.limits?.activeMs ?? 0),
    endedBy: null,
    overrunMicros: null
  },
  undelivered: null,
  hasOtherMessages: false,
  reply: {
    operationId: chat.request.operationId,
    text,
    isComplete: true,
    outcome: 'completed',
    finishedAt: iso(chat.startedAt + 30_000),
    model: chat.request.model
  }
})

/** The host side of read-only chats: what it was asked, and answers that a test writes. */
export function reviewerChatHost(root: string, read: (chat: FakeChat) => object) {
  const chats: FakeChat[] = []
  const access: SessionAccessSupportResult = {
    isolated: true,
    readOnlyTools: ['Read', 'Grep', 'Glob'],
    filesOutsideWorkspace: 'not-denied',
    reason: null
  }
  const host = {
    chats,
    read,
    access,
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
        const request = sessionStartChatParams.parse(input)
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
        return sessionStartChatResult.parse({
          status: 'started',
          sessionId: chat.sessionId,
          agent: request.agent,
          model: request.model,
          startedAt: iso(chat.startedAt),
          ...(!host.promptDelivered(chat) && { promptDelivered: false })
        })
      },
      readChat: async ({ sessionId }: { sessionId: string }) => {
        const { reply, ...chat } = looked.parse(host.read(find(sessionId)))
        const { text: _text, isComplete: _isComplete, ...turn } = reply ?? {}
        return sessionReadChatResult.parse(
          chat.found ? { ...chat, newestTurn: reply ? turn : null } : chat
        )
      },
      readReply: async ({ sessionId }: { sessionId: string }) => {
        const { found, reply = null } = looked.parse(host.read(find(sessionId)))
        return sessionReadReplyResult.parse(found ? { found, reply } : { found })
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
