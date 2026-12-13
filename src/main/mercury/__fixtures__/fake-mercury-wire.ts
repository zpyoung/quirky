// The scripted Mercury owner's wire forms: JSON-RPC refusals as the owner shapes them, receipts,
// and frame reading.

import { mercuryDigest } from '../mercury-execution-policy'

export type Json = Record<string, unknown>

export type FakeAdmission = {
  admissionId: string
  submissionId: string
  text: string
  status: 'queued' | 'started' | 'unknown' | 'terminal'
  outcome: string | null
  executionGeneration: number
  sequence: number
  result: Json | null
}

export type FakeSession = {
  id: string
  requestId: string
  replayEpoch: string
  sequence: number
  generation: number
  events: Json[]
  admissions: FakeAdmission[]
  prompts: Map<string, Json>
  binding: {
    connection: number
    digest: string
    revision: number
    state: 'active' | 'invalidated' | 'revoked'
  } | null
  subscribers: Set<number>
}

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

/** An approval the owner offers for one terminal call at `generation`. */
export function approvalPayload(promptId: string, generation: number): Json {
  return {
    kind: 'approval',
    prompt_id: promptId,
    request_id: promptId,
    execution_generation: generation,
    choices: ['once', 'deny'],
    tool_name: 'terminal',
    command: 'terminal({"command":"printf ran"})',
    description: 'Approve this Rust tool call once?',
    timeout_s: 300
  }
}

/**
 * `session.policy.revoke` as the owner checks it: only an optional `revision`, against the binding
 * held now, so a stale revoke can't take back a newer bind. The session then refuses every send
 * until a strictly higher bind, and its subscribers see the revocation as a `session.policy` event.
 */
export function revokeFakePolicy(
  session: FakeSession,
  params: Json,
  gateway: { emit(sessionId: string, type: string, payload: Json): unknown }
): Json {
  if (!session.binding || session.binding.state !== 'active') {
    throw new FakeRefusal(4009, 'policy_not_bound')
  }
  if (params.revision !== undefined && params.revision !== session.binding.revision) {
    throw new FakeRefusal(4009, 'stale_revision')
  }
  session.binding.state = 'revoked'
  const report = {
    extension: 'execution-policy-v1',
    state: 'revoked',
    reason: 'revoked',
    session: session.id,
    revision: session.binding.revision,
    policy_digest: session.binding.digest
  }
  gateway.emit(session.id, 'session.policy', report)
  return report
}

/** The binding a bind makes; one after a revocation must be strictly higher than the one revoked. */
export function fakeBinding(
  session: FakeSession,
  connection: number,
  policy: Json
): NonNullable<FakeSession['binding']> {
  const revision = typeof policy.revision === 'number' ? policy.revision : 0
  if (session.binding?.state === 'revoked' && revision <= session.binding.revision) {
    throw new FakeRefusal(4009, 'stale_revision')
  }
  return { connection, digest: mercuryDigest(policy), revision, state: 'active' }
}
