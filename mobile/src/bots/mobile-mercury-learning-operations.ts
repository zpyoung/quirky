import { z } from 'zod'
import {
  MERCURY_LEARNING_FEATURE_VALUES,
  MERCURY_LEARNING_UNAVAILABLE_VALUES,
  MERCURY_SKILL_REVIEW_ORIGIN_VALUES
} from '../../../src/shared/mercury-learning'
import type { RpcMethodName } from '../transport/rpc-params-contract'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'

function learningOperation<Method extends RpcMethodName, Value>(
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

const featureState = z.union([
  z.looseObject({ available: z.literal(true) }),
  z.looseObject({
    available: z.literal(false),
    reason: z.enum(MERCURY_LEARNING_UNAVAILABLE_VALUES)
  })
])

export const mobileMercuryLearningStatus = learningOperation(
  'mercuryLearning.status',
  z.looseObject({
    features: z.record(z.enum(MERCURY_LEARNING_FEATURE_VALUES), featureState)
  })
)

const note = z.looseObject({
  id: z.string(),
  text: z.string(),
  origin: z.enum(['agent', 'host', 'unknown'])
})

export const mobileMercuryNotesList = learningOperation(
  'mercuryLearning.notesList',
  z.looseObject({ revision: z.number(), entries: z.array(note) })
)

export const mobileMercuryNoteCorrect = learningOperation(
  'mercuryLearning.noteCorrect',
  z.looseObject({ revision: z.number(), entry: note })
)

export const mobileMercuryNoteForget = learningOperation(
  'mercuryLearning.noteForget',
  z.looseObject({ retained: z.array(z.string()) })
)

const reviewSummary = z.looseObject({
  id: z.string(),
  revision: z.string(),
  status: z.enum(['pending', 'approved', 'rejected']),
  skills: z.array(z.string()),
  stale: z.boolean(),
  origin: z.enum(MERCURY_SKILL_REVIEW_ORIGIN_VALUES).catch('unknown'),
  sessionId: z.string().nullable().catch(null)
})

export const mobileMercurySkillReviews = learningOperation(
  'mercuryLearning.skillReviews',
  z.looseObject({ reviews: z.array(reviewSummary) })
)

export const mobileMercurySkillReview = learningOperation(
  'mercuryLearning.skillReview',
  reviewSummary.extend({
    changes: z.array(
      z.looseObject({
        name: z.string(),
        files: z.array(
          z.looseObject({ path: z.string(), after: z.string().nullable(), executable: z.boolean() })
        ),
        requestedTools: z.array(z.string())
      })
    )
  })
)

export const mobileMercurySkillDecide = learningOperation(
  'mercuryLearning.skillDecide',
  reviewSummary
)

export const mobileMercurySkillHistory = learningOperation(
  'mercuryLearning.skillHistory',
  z.looseObject({
    name: z.string(),
    current: z.number(),
    revisions: z.array(
      z.looseObject({ revision: z.number(), action: z.string(), origin: z.string() })
    )
  })
)

export const mobileMercurySkillRestore = learningOperation(
  'mercuryLearning.skillRestore',
  reviewSummary
)

export const mobileMercurySkillShare = learningOperation(
  'mercuryLearning.skillShare',
  reviewSummary
)
