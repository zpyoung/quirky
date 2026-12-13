// The scripted Mercury owner's wire forms: JSON-RPC refusals as the owner shapes them, receipts,
// and frame reading.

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
 * `session.policy.revoke` for the bound policy it names: the session refuses every send until a
 * new bind, and its subscribers see the revocation as a `session.policy` event.
 */
export function revokeFakePolicy(
  session: FakeSession,
  params: Json,
  gateway: { emit(sessionId: string, type: string, payload: Json): unknown }
): Json {
  if (!session.binding || session.binding.digest !== params.policy_digest) {
    throw new FakeRefusal(4009, 'policy_mismatch')
  }
  session.binding.state = 'revoked'
  const report = {
    extension: 'execution-policy-v1',
    state: 'revoked',
    reason: typeof params.reason === 'string' ? params.reason : 'revoked',
    session: session.id,
    policy_digest: session.binding.digest
  }
  gateway.emit(session.id, 'session.policy', report)
  return report
}
