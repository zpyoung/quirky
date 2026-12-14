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
import { BOT_DELIVERY_STATES } from '../../../src/shared/bots/bot-delivery-types'
import {
  BOT_ASSIGNMENT_BLOCKERS,
  BOT_ASSIGNMENT_STATES
} from '../../../src/shared/bots/bot-assignment-types'
import type { RpcMethodName } from '../transport/rpc-params-contract'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'

const botDeliveryViewSchema = z.looseObject({
  id: z.string(),
  title: z.string(),
  state: z.enum(BOT_DELIVERY_STATES),
  attempts: z.number(),
  availableAt: z.number().nullable(),
  reason: z.string().nullable()
})
export type MobileBotDelivery = z.infer<typeof botDeliveryViewSchema>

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
    waits: z.array(botWaitSchema),
    deliveries: z.array(botDeliveryViewSchema).optional(),
    nextWakeAt: z.number().nullable().optional()
  })
)

export const mobileBotDelivery = botOperation('bots.delivery', z.object({ ok: z.boolean() }))

const botAssignmentViewSchema = z.looseObject({
  assignmentId: z.string(),
  parentAssignmentId: z.string().nullable(),
  title: z.string(),
  kind: z.string(),
  state: z.enum(BOT_ASSIGNMENT_STATES),
  depth: z.number(),
  attempt: z.number(),
  // a blocker a newer host adds reads as its code
  blockers: z.array(z.union([z.enum(BOT_ASSIGNMENT_BLOCKERS), z.string()])),
  budgetRef: z.string().nullable(),
  usage: z.object({ turns: z.number(), rewakes: z.number() }),
  cancelReason: z.string().nullable(),
  createdAt: z.number()
})
export type MobileBotAssignment = z.infer<typeof botAssignmentViewSchema>

export const mobileBotAssignments = botOperation(
  'bots.assignments',
  z.object({ assignments: z.array(botAssignmentViewSchema) })
)

export const mobileBotAssignmentAction = botOperation(
  'bots.assignmentAction',
  z.object({ ok: z.boolean() })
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
  profileKey: z.string(),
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

const heldSpendSchema = z.looseObject({
  inFlightCalls: z.number(),
  uncertainCalls: z.number(),
  heldMicros: z.number()
})

// fields a host from before spend snapshots doesn't send read as unknown
const mercuryMigrationSchema = z.looseObject({
  stage: z.string(),
  previewEnrolled: z.boolean(),
  decision: z.enum(['undecided', 'declined', 'migrated', 'rolled-back']),
  offer: z.boolean(),
  blockers: z.array(z.string()),
  slots: z.array(
    z.looseObject({
      profileKey: z.string(),
      label: z.string(),
      engine: z.enum(['claude', 'mercury']),
      block: z.string().nullable(),
      spendBlock: z.looseObject({ reason: z.string() }).nullable().optional(),
      unattendedReady: z.boolean().optional()
    })
  ),
  lastRun: z
    .looseObject({
      correlationId: z.string(),
      phase: z.enum(['running', 'done', 'interrupted']),
      slots: z.array(
        z.looseObject({
          from: z.enum(['claude', 'mercury']),
          result: z.string(),
          ambiguous: z.number().nullable(),
          unresolved: heldSpendSchema.nullable().optional(),
          stopConfirmed: z.boolean().nullable().optional()
        })
      )
    })
    .nullable()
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

const spendPeriodSchema = z.looseObject({
  period: z.enum(['day', 'week', 'month']),
  limitMicros: z.number().nullable(),
  projectedMicros: z.number(),
  uncertainCalls: z.number()
})

/** Read-only on the phone: limits change only on the computer. */
export const mobileMercurySpendSummary = botOperation(
  'mercurySpend.summary',
  z.looseObject({
    profiles: z.array(
      z.looseObject({ profileKey: z.string(), periods: z.array(spendPeriodSchema) })
    )
  })
)
const mercuryChangeItemSchema = z.looseObject({
  proposalId: z.string(),
  key: z.string().nullable(),
  summary: z.string(),
  status: z.string(),
  resource: z.looseObject({ kind: z.string(), id: z.string() }),
  change: z.array(z.string()),
  reason: z.string().nullable(),
  canRetry: z.boolean(),
  canRestore: z.boolean()
})

export const mobileMercuryChangesList = botOperation(
  'mercuryChanges.list',
  z.looseObject({
    entries: z.array(
      z.looseObject({
        id: z.string(),
        kind: z.string(),
        title: z.string(),
        status: z.string(),
        createdAt: z.number(),
        items: z.array(mercuryChangeItemSchema)
      })
    )
  })
)

export const mobileMercuryChangesRetry = botOperation(
  'mercuryChanges.retry',
  z.looseObject({ proposalId: z.string() })
)

export const mobileMercuryChangesRestore = botOperation(
  'mercuryChanges.restore',
  z.looseObject({ proposalId: z.string() })
)
