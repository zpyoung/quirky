// The scripted Mercury owner's wire forms: JSON-RPC refusals as the owner shapes them, receipts,
// and frame reading.

import type { FakeAdmission } from './fake-mercury-native-gateway'

export type Json = Record<string, unknown>

export class FakeRefusal extends Error {
  constructor(
    readonly code: number,
    readonly reason: string
  ) {
    super(reason)
  }

  wire(): Json {
    return { code: this.code, message: this.reason, data: { reason: this.reason } }
  }
}

export function receiptOf(admission: FakeAdmission, gateway: { authorityEpoch: number }): Json {
  return {
    admission_id: admission.admissionId,
    authority_epoch: gateway.authorityEpoch,
    execution_generation: admission.executionGeneration,
    outcome: admission.outcome,
    status: admission.status,
    sequence: admission.sequence,
    ...(admission.result ? { result: admission.result } : {})
  }
}

export function isJson(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function readFrame(text: string): { id: unknown; method: string; params: Json } {
  const frame: unknown = JSON.parse(text)
  if (!isJson(frame) || typeof frame.method !== 'string') {
    throw new Error('the fake gateway received a malformed frame')
  }
  return { id: frame.id, method: frame.method, params: isJson(frame.params) ? frame.params : {} }
}
