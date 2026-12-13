import { z } from 'zod'
import { inboxItemSchema } from '../../../src/shared/avatar/avatar-schema'
import {
  botChatSchema,
  botDefinitionSchema,
  botDraftSchema,
  botItemActivitySchema,
  botItemSchema,
  botWaitSchema
} from '../../../src/shared/bots/bot-schema'
import type { RpcMethodName } from '../transport/rpc-params-contract'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'

function botOperation<Method extends RpcMethodName, Value>(
  method: Method,
  schema: z.ZodType<Value>
) {
  return bindDeferredRpcOperation(
    defineRpcOperation({
      name: method,
      method,
      acceptance: 'require-result-or-throw-message',
      barrier: 'after-caller-barrier',
      read: rpcResultVariant(method, schema)
    })
  )
}

export const mobileBotsList = botOperation(
  'bots.list',
  z.object({
    bots: z.array(
      z.object({
        bot: botDefinitionSchema,
        openItems: z.number(),
        needsYou: z.number(),
        newestLine: z.string().nullable()
      })
    ),
    allPaused: z.boolean(),
    drafts: z.array(botDraftSchema)
  })
)

export const mobileBotGet = botOperation(
  'bots.get',
  z.object({
    bot: botDefinitionSchema,
    allPaused: z.boolean(),
    items: z.array(botItemSchema),
    chats: z.array(botChatSchema),
    waits: z.array(botWaitSchema)
  })
)

export const mobileBotItem = botOperation(
  'bots.item',
  z.object({
    item: botItemSchema,
    activity: z.array(botItemActivitySchema),
    waits: z.array(botWaitSchema),
    outsider: z.object({ sender: z.string(), text: z.string() }).optional()
  })
)

export const mobileBotHomeChat = botOperation(
  'bots.homeChat',
  z.object({
    sessionId: z.string(),
    tabId: z.string().nullable(),
    worktreeId: z.string()
  })
)

export const mobileBotCreate = botOperation('bots.create', z.object({ bot: botDefinitionSchema }))
export const mobileBotReopen = botOperation('avatar.reopen', z.object({ item: inboxItemSchema }))

const mercuryProfileSchema = z.looseObject({
  role: z.enum(['avatar', 'bot']),
  botId: z.string().nullable(),
  engine: z.enum(['claude', 'mercury']),
  paused: z.boolean(),
  readiness: z.looseObject({ state: z.enum(['ready', 'blocked']), reason: z.string().optional() })
})

export const mobileMercuryProfilesList = botOperation(
  'mercuryProfiles.list',
  z.looseObject({ profiles: z.array(mercuryProfileSchema) })
)

export const mobileMercuryProfileSetPaused = botOperation(
  'mercuryProfiles.setPaused',
  mercuryProfileSchema
)

const mercuryMigrationSchema = z.looseObject({
  decision: z.enum(['undecided', 'declined', 'migrated', 'rolled-back']),
  offer: z.boolean(),
  blockers: z.array(z.string()),
  slots: z.array(z.looseObject({ engine: z.enum(['claude', 'mercury']) })),
  lastRun: z.looseObject({ phase: z.enum(['running', 'done', 'interrupted']) }).nullable()
})
export type MobileMercuryMigrationStatus = z.infer<typeof mercuryMigrationSchema>

export const mobileMercuryMigrationStatus = botOperation(
  'mercuryMigration.status',
  mercuryMigrationSchema
)

export const mobileMercuryMigrationDecline = botOperation(
  'mercuryMigration.decline',
  mercuryMigrationSchema
)

export const mobileMercuryMigrationRollback = botOperation(
  'mercuryMigration.rollback',
  mercuryMigrationSchema
)
