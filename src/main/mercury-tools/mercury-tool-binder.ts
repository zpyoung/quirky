// Plans one bind of one Mercury chat for Quirky's tools: the chat's scoped grant at a rising
// revision, the profile's endpoint for this owner instance, and a fresh capability registered with
// the bridge before the bind. An owner whose lease didn't negotiate authenticated MCP sessions gets
// no plan, so the chat binds the empty grant and no request of it can reach the bridge.

import { randomBytes } from 'node:crypto'
import type { MercuryBindPlan, MercuryChatBinder } from '../mercury/mercury-chat-contract'
import {
  emptyMercuryPolicyGrant,
  mercuryDigest,
  mercuryPolicyDocument,
  type MercuryToolGrant
} from '../mercury/mercury-execution-policy'
import type { MercuryProfileSlot } from '../mercury/mercury-profile-registry'
import { mercuryProfileKey, type MercuryProfileRef } from '../mercury/mercury-profile-store'
import type { MercuryRuntimeFeatures } from '../mercury/mercury-runtime-capabilities'
import {
  MERCURY_MCP_BINDING_HEADERS,
  type MercuryLiveSession,
  type MercuryMcpBridge,
  type MercuryMcpEndpoint
} from './mercury-mcp-bridge'
import type { MercuryToolBindings } from './mercury-tool-bindings'
import {
  mercuryScopedTools,
  mercuryToolGrant,
  type MercuryBridgeTool
} from './mercury-tool-catalog'
import type { MercuryToolRole } from './mercury-tool-contract'

export type MercuryToolBindDeps = {
  bridge: Pick<MercuryMcpBridge, 'endpoint'>
  bindings: MercuryToolBindings
  tools: (role: MercuryToolRole) => readonly MercuryBridgeTool[]
  session: (chatKey: string) => MercuryLiveSession | null
  slotKey: (slot: MercuryProfileSlot) => string
  writeEndpoint: (profileKey: string, endpoint: MercuryMcpEndpoint) => Promise<void>
  nextRevision: () => number
  /** Grants from other sources a chat's bind adds, such as owner-enabled memory recall. */
  extraGrants?: (ref: MercuryProfileRef, chatKey: string) => readonly MercuryToolGrant[]
}

/** Whether the owner's readiness proof negotiated mcp-session-binding-v1 with every header the
 *  bridge checks. What the owner advertises without that proof never counts. */
export function mercuryOwnerBindsToolSessions(runtime: MercuryRuntimeFeatures): boolean {
  const sent = new Set(runtime.mcpSessionBinding?.headers.map((name) => name.toLowerCase()))
  return (
    runtime.capabilities.includes('mcp-session-binding-v1') &&
    Object.values(MERCURY_MCP_BINDING_HEADERS).every((name) => sent.has(name))
  )
}

export async function planMercuryToolBind(
  deps: MercuryToolBindDeps,
  input: Parameters<MercuryChatBinder>[0]
): Promise<MercuryBindPlan | null> {
  const { ref, chatKey, sessionId, live } = input
  if (!mercuryOwnerBindsToolSessions(live.lease.runtime)) {
    return null
  }
  const role = ref.role
  const profileKey = mercuryProfileKey(ref)
  const granted = () => {
    const session = deps.session(chatKey)
    const scope = session && deps.slotKey(session.slot) === profileKey ? session.scope : 'none'
    return { session, scope, tools: session ? mercuryScopedTools(deps.tools(role), scope) : [] }
  }
  const { session, scope, tools } = granted()
  const revision = deps.nextRevision()
  const extra = (deps.extraGrants?.(ref, chatKey) ?? []).filter(
    (tool) => !tool.source.startsWith('mcp:')
  )
  if (!session || tools.length === 0) {
    const empty = emptyMercuryPolicyGrant(role)
    return {
      grant: { ...empty, revision, tools: extra },
      settle: () => {},
      // a chat reattached while no runtime named it is given its tools when it opens
      stands: () => granted().tools.length === 0
    }
  }
  const endpoint = deps.bridge.endpoint(profileKey, role, live.lease.instanceId)
  await deps.writeEndpoint(profileKey, endpoint)
  const scoped = mercuryToolGrant(role, tools, revision)
  const grant = { ...scoped, tools: [...scoped.tools, ...extra] }
  const policyDigest = mercuryDigest(
    mercuryPolicyDocument(grant, {
      profileId: live.lease.profileId,
      sessionId,
      authorityEpoch: live.lease.authorityEpoch
    })
  )
  const capability = randomBytes(32).toString('base64url')
  const registered = deps.bindings.register(capability, {
    profileKey,
    role,
    slot: session.slot,
    mercurySessionId: sessionId,
    chatKey,
    scope,
    policyDigest,
    tools: new Set(tools.map((tool) => tool.name))
  })
  if (!registered) {
    throw new Error('Quirky cannot bind another Mercury tool session now.')
  }
  return {
    grant,
    mcpSession: { endpoint: endpoint.url, capability },
    settle: (proven) =>
      proven ? deps.bindings.activate(capability) : deps.bindings.revoke(capability),
    stands: () => deps.bindings.find(capability, sessionId, policyDigest) !== null
  }
}
