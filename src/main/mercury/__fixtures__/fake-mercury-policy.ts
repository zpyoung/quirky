// The scripted Mercury owner's host policy bindings: `session.policy.bind` and
// `session.policy.revoke` as the owner checks them, and the reports it answers with.

import { mercuryDigest } from '../mercury-execution-policy'
import { FakeRefusal, isJson, type FakeSession, type Json } from './fake-mercury-wire'

type PolicyGateway = { profileId: string; authorityEpoch: number }

/**
 * `session.policy.bind` on `session` for `connection`. The policy must name this profile, this
 * session and the current gateway generation; the binding then ends with that connection.
 */
export function bindFakePolicy(
  session: FakeSession,
  connection: number,
  params: Json,
  gateway: PolicyGateway
): Json {
  const policy = isJson(params.policy) ? params.policy : {}
  if (policy.profile !== gateway.profileId) {
    throw new FakeRefusal(4001, 'unsupported_profile')
  }
  if (policy.session !== session.id) {
    throw new FakeRefusal(4001, 'policy_session_mismatch')
  }
  if (policy.gateway_generation !== gateway.authorityEpoch) {
    throw new FakeRefusal(4009, 'stale_generation')
  }
  const binding = fakeBinding(session, connection, policy)
  session.binding = binding
  const mcpSession = isJson(params.mcp_session) ? params.mcp_session : null
  return {
    extension: 'execution-policy-v1',
    state: 'active',
    reason: null,
    policy_id: policy.policy_id,
    revision: policy.revision,
    profile: gateway.profileId,
    session: session.id,
    gateway_generation: gateway.authorityEpoch,
    policy_digest: binding.digest,
    // an owner bound to an MCP session offers the tools granted from it
    tools: mcpSession && Array.isArray(policy.tools) ? policy.tools : [],
    withheld: [],
    missing: [],
    discovery_errors: [],
    ...(mcpSession
      ? {
          mcp_session: {
            contract: 'mcp-session-binding-v1',
            version: mcpSession.version,
            endpoint: mcpSession.endpoint
          }
        }
      : {})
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
