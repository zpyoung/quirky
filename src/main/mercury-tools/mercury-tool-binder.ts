// Plans one bind of one Mercury chat for Quirky's tools: the chat's scoped grant at a rising
// revision, the profile's endpoint for this owner instance, and a fresh capability registered with
// the bridge before the bind. An owner that doesn't bind authenticated MCP sessions gets no plan,
// so the chat binds the empty grant and no request of it can reach the bridge.

import { randomBytes } from 'node:crypto'
import type { MercuryBindPlan, MercuryChatBinder } from '../mercury/mercury-chat-contract'
import {
  emptyMercuryPolicyGrant,
  mercuryDigest,
  mercuryPolicyDocument
} from '../mercury/mercury-execution-policy'
import type { MercuryProfileSlot } from '../mercury/mercury-profile-registry'
import { mercuryProfileKey } from '../mercury/mercury-profile-store'
import type { MercuryLiveSession, MercuryMcpBridge, MercuryMcpEndpoint } from './mercury-mcp-bridge'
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
}

export async function planMercuryToolBind(
  deps: MercuryToolBindDeps,
  input: Parameters<MercuryChatBinder>[0]
): Promise<MercuryBindPlan | null> {
  const { ref, chatKey, sessionId, live } = input
  if (!live.connection.supportsMcpSessionBinding) {
    return null
  }
  const role = ref.role
  const profileKey = mercuryProfileKey(ref)
  const session = deps.session(chatKey)
  const scope = session && deps.slotKey(session.slot) === profileKey ? session.scope : 'none'
  const tools = session ? mercuryScopedTools(deps.tools(role), scope) : []
  const revision = deps.nextRevision()
  if (!session || tools.length === 0) {
    return { grant: { ...emptyMercuryPolicyGrant(role), revision }, settle: () => {} }
  }
  const endpoint = deps.bridge.endpoint(profileKey, role, live.lease.instanceId)
  await deps.writeEndpoint(profileKey, endpoint)
  const grant = mercuryToolGrant(role, tools, revision)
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
      proven ? deps.bindings.activate(capability) : deps.bindings.revoke(capability)
  }
}
