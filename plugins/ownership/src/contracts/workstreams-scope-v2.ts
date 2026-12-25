import { z } from 'zod'

export const WORKSTREAMS = 'quirky.workstreams'
export const CONSULTATION_VERSION = 2

const token = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/)

const refused = z.strictObject({
  status: z.literal('refused'),
  operationId: token,
  code: z.enum([
    'not_in_workstream',
    'not_found',
    'invalid_state',
    'invalid_option',
    'owner_required',
    'refused'
  ]),
  reason: z.string().max(512)
})

export type ConsultationOption = { id: string; label: string; description?: string }

export type ConsultRequest = {
  operationId: string
  workspaceId: string
  correlationId: string
  domain: string
  answerBy: 'domain-owner' | 'owner'
  title: string
  body: string
  options: ConsultationOption[]
}

export const consultResult = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('filed'),
    operationId: token,
    decisionId: token,
    scopeId: token
  }),
  refused
])

export const consultationState = z.strictObject({
  decisionId: token,
  state: z.enum(['awaiting-domain-owner', 'waiting-on-you', 'settled', 'withdrawn', 'missing']),
  optionId: z.string().nullable(),
  text: z.string().nullable(),
  settledBy: z.enum(['domain-owner', 'owner', 'paired-device']).nullable(),
  actor: z.string().nullable(),
  settledAt: z.number().int().nullable()
})
export const consultationsResult = z.strictObject({ consultations: z.array(consultationState) })

export const consultationReceipt = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.enum(['settled', 'escalated', 'withdrawn']),
    operationId: token
  }),
  refused
])

export type ConsultationState = z.infer<typeof consultationState>
