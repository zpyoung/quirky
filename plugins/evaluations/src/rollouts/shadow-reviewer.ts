import { z } from 'zod'
import {
  configurationRefSchema,
  decisionReasonSchema,
  evidenceQualitySchema,
  epochMsSchema,
  sha256Schema,
  tokenSchema
} from '../evidence/evidence-records'
import { reviewSideSchema } from './shadow-review'

export const shadowLimitsSchema = z.strictObject({
  costMicros: z.number().int().positive(),
  activeMs: z.number().int().positive()
})

/** It says nothing about the live review, so the shadow reviewer can't copy it. */
export const shadowSendSchema = z.strictObject({
  operationId: tokenSchema,
  configuration: configurationRefSchema,
  inputDigest: sha256Schema,
  /** A read-only copy. The live workspace is never named. */
  snapshotDigest: sha256Schema,
  limits: shadowLimitsSchema,
  /** The reviewer refuses to start after this. */
  expiresAt: epochMsSchema
})

export const launchReplySchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('started'), reference: z.string().min(1) }),
  z.object({
    status: z.literal('not-started'),
    reason: decisionReasonSchema,
    isUnavailable: z.boolean()
  }),
  z.object({ status: z.literal('unknown') }),
  z.object({ status: z.literal('missing') })
])

const wholeAmount = z.number().int().nonnegative()

export const progressSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('unknown') }),
  z.object({ status: z.literal('running') }),
  z.object({
    status: z.literal('ended'),
    /** Null is unknown, and may come later. */
    cost: z.object({ currency: z.string(), micros: wholeAmount }).nullable(),
    quality: evidenceQualitySchema,
    activeMs: wholeAmount.nullable(),
    isFinal: z.boolean()
  })
])

export const stopReplySchema = z.object({ ended: z.boolean() })

export const shadowResultSchema = z.object({
  /** It ran in its own context, on the snapshot. */
  isIsolated: z.boolean(),
  candidate: reviewSideSchema
})

export type ShadowLimits = z.infer<typeof shadowLimitsSchema>
export type ShadowSend = z.infer<typeof shadowSendSchema>
export type ShadowResult = z.infer<typeof shadowResultSchema>

export type ShadowProgress = z.infer<typeof progressSchema>
type LaunchReply = z.infer<typeof launchReplySchema>

/** Launches read-only reviews. Its methods make the promises of a `TrialLauncher`. */
export type ShadowReviewer = {
  /** True only when no review can pass the cost or time in its `limits`, even while nobody looks. */
  readonly enforcesLimits: boolean
  start(send: ShadowSend): Promise<LaunchReply>
  /** `missing` doesn't prove that nothing will start: the request may still be on its way. */
  find(operationId: string): Promise<LaunchReply>
  observe(reference: string): Promise<ShadowProgress>
  /** Null while it isn't ready. */
  result(reference: string): Promise<ShadowResult | null>
  stop(operationId: string, reference: string): Promise<{ ended: boolean }>
}
