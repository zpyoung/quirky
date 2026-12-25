import type { Context } from '@quirky/plugin-sdk'
import type { z } from 'zod'
import {
  CONSULTATION_VERSION,
  consultationReceipt,
  consultationsResult,
  consultResult,
  WORKSTREAMS,
  type ConsultationOption,
  type ConsultationState,
  type ConsultRequest
} from '../contracts/workstreams-scope-v2'

const READ_LIMIT = 50

export const UNAVAILABLE_REASONS = ['not_enabled', 'incompatible', 'unreadable'] as const

/** Workstreams is off, too old for consultations, failed, or answered in an unknown form. */
export class WorkstreamsUnavailableError extends Error {
  constructor(readonly reason: (typeof UNAVAILABLE_REASONS)[number]) {
    super(`Workstreams consultations are unavailable: ${reason}`)
    this.name = 'WorkstreamsUnavailableError'
  }
}

/** The only module that calls Workstreams. */
export function createConsultationClient(
  requests: Pick<Context['requests'], 'send'>,
  projectKey: string
) {
  const send = async <Schema extends z.ZodType>(
    name: string,
    input: Record<string, unknown>,
    schema: Schema
  ): Promise<z.infer<Schema>> => {
    const response = await requests
      .send({ pluginKey: WORKSTREAMS, name, version: CONSULTATION_VERSION, projectKey, input })
      .catch((error: unknown) => {
        // The host throws this when Workstreams has no grant for the project.
        const denied = error instanceof Error && error.message.includes('scope_denied')
        console.error('Workstreams did not answer', name, error)
        throw new WorkstreamsUnavailableError(denied ? 'not_enabled' : 'unreadable')
      })
    if (!response.available) {
      throw new WorkstreamsUnavailableError(response.reason)
    }
    const parsed = schema.safeParse(response.result)
    if (!parsed.success) {
      throw new WorkstreamsUnavailableError('unreadable')
    }
    return parsed.data
  }
  return {
    consult: (request: ConsultRequest) => send('scope.consult', { ...request }, consultResult),
    async read(decisionIds: readonly string[]): Promise<Map<string, ConsultationState>> {
      const found = new Map<string, ConsultationState>()
      for (let start = 0; start < decisionIds.length; start += READ_LIMIT) {
        const page = decisionIds.slice(start, start + READ_LIMIT)
        const { consultations } = await send(
          'scope.consultations',
          { decisionIds: page },
          consultationsResult
        )
        for (const state of consultations) {
          found.set(state.decisionId, state)
        }
      }
      return found
    },
    answer: (input: {
      operationId: string
      decisionId: string
      domain: string
      optionId: string
      text: string | null
    }) => send('scope.answerConsultation', input, consultationReceipt),
    escalate: (input: {
      operationId: string
      decisionId: string
      title: string
      body: string
      options: ConsultationOption[]
    }) => send('scope.escalateConsultation', input, consultationReceipt),
    withdraw: (input: { operationId: string; decisionId: string; reason: string }) =>
      send('scope.withdrawConsultation', input, consultationReceipt)
  }
}

export type ConsultationClient = ReturnType<typeof createConsultationClient>
