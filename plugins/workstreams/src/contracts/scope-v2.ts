import { z } from 'zod'
import { scopeRequestDecisionParams, scopeToken, workspaceHandle } from './scope-v1'

/** Adds consultations, which need no execution lease. Every v1 operation and payload is unchanged. */
export const WORKSTREAMS_CONSULTATION_CONTRACT_VERSION = 2 as const

const options = scopeRequestDecisionParams.shape.options.min(1)
const reason = z.string().max(512)

export const consultationRefusalCode = z.enum([
  /** No active workstream in this project holds the workspace. */
  'not_in_workstream',
  'not_found',
  'invalid_state',
  'invalid_option',
  /** The question is with a person now, so an agent's answer no longer counts. */
  'owner_required',
  'refused'
])

const refused = z.strictObject({
  status: z.literal('refused'),
  operationId: scopeToken,
  code: consultationRefusalCode,
  reason
})

export const scopeConsultParams = z.strictObject({
  operationId: scopeToken,
  workspaceId: workspaceHandle,
  correlationId: scopeToken,
  domain: scopeToken,
  answerBy: z.enum(['domain-owner', 'owner']),
  title: z.string().min(1).max(256),
  body: z.string().max(8192),
  options
})
export const scopeConsultResult = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('filed'),
    operationId: scopeToken,
    decisionId: scopeToken,
    scopeId: scopeToken
  }),
  refused
])

export const consultationsGetParams = z.strictObject({
  decisionIds: z.array(scopeToken).min(1).max(50)
})
export const consultationState = z.strictObject({
  decisionId: scopeToken,
  state: z.enum(['awaiting-domain-owner', 'waiting-on-you', 'settled', 'withdrawn', 'missing']),
  optionId: z.string().max(128).nullable(),
  text: z.string().max(4096).nullable(),
  settledBy: z.enum(['domain-owner', 'owner', 'paired-device']).nullable(),
  actor: z.string().max(256).nullable(),
  settledAt: z.number().int().nonnegative().nullable()
})
export const consultationsGetResult = z.strictObject({
  consultations: z.array(consultationState).max(50)
})

export const consultationAnswerParams = z.strictObject({
  operationId: scopeToken,
  decisionId: scopeToken,
  domain: scopeToken,
  optionId: z.string().min(1).max(128),
  text: z.string().max(4096).nullable()
})
export const consultationAnswerResult = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('settled'), operationId: scopeToken }),
  refused
])

export const consultationEscalateParams = z.strictObject({
  operationId: scopeToken,
  decisionId: scopeToken,
  title: z.string().min(1).max(256),
  body: z.string().max(8192),
  options
})
export const consultationEscalateResult = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('escalated'), operationId: scopeToken }),
  refused
])

export const consultationWithdrawParams = z.strictObject({
  operationId: scopeToken,
  decisionId: scopeToken,
  reason: reason.min(1)
})
export const consultationWithdrawResult = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('withdrawn'), operationId: scopeToken }),
  refused
])

export type ConsultationRefusalCode = z.infer<typeof consultationRefusalCode>
export type ConsultationState = z.infer<typeof consultationState>
export type ScopeConsultResult = z.infer<typeof scopeConsultResult>
export type ConsultationsGetResult = z.infer<typeof consultationsGetResult>
export type ConsultationAnswerResult = z.infer<typeof consultationAnswerResult>
export type ConsultationEscalateResult = z.infer<typeof consultationEscalateResult>
export type ConsultationWithdrawResult = z.infer<typeof consultationWithdrawResult>
