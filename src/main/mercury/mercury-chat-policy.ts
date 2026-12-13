// Binds a chat's execution policy on the connection it is attached on. The owner refuses every turn
// of an unbound session, and a binding lasts only as long as that connection, so this runs on each
// attach and again whenever the owner reports the binding invalidated.

import {
  MercuryChatUnavailableError,
  type MercuryBindPlan,
  type MercuryLive
} from './mercury-chat-contract'
import {
  mercuryInventoryMatches,
  mercuryPolicyBound,
  mercuryPolicyDocument,
  readMercuryPolicyReport,
  type MercuryPolicyDocument,
  type MercuryPolicyGrant
} from './mercury-execution-policy'
import { isRecord } from './mercury-owner-control'

/** Binds `grant`, or the plan's grant and MCP session, for `sessionId` at the live owner's
 *  generation; anything short of the exact document reported active refuses the chat. */
export async function bindMercuryChatPolicy(
  live: MercuryLive,
  grant: MercuryPolicyGrant,
  sessionId: string,
  plan: MercuryBindPlan | null = null
): Promise<MercuryPolicyDocument> {
  let proven = false
  try {
    const document = mercuryPolicyDocument(plan?.grant ?? grant, {
      profileId: live.lease.profileId,
      sessionId,
      authorityEpoch: live.lease.authorityEpoch
    })
    const mcpSession = plan?.mcpSession
    const report = await live.connection.request('session.policy.bind', {
      session_id: sessionId,
      policy: document,
      ...(mcpSession === undefined ? {} : { mcp_session: { version: 1, ...mcpSession } })
    })
    if (!mercuryPolicyBound(report, document)) {
      throw new MercuryChatUnavailableError(
        readMercuryPolicyReport(report).reason ?? 'policy_unavailable'
      )
    }
    if (!mercuryInventoryMatches(report, document)) {
      throw new MercuryChatUnavailableError('inventory_mismatch')
    }
    if (mcpSession !== undefined && !mcpSessionBound(report)) {
      throw new MercuryChatUnavailableError('mcp_session_unbound')
    }
    proven = true
    return document
  } finally {
    plan?.settle(proven)
  }
}

/** Whether the report says the owner bound the MCP session this bind carried; it names no secret. */
function mcpSessionBound(report: unknown): boolean {
  const bound = isRecord(report) ? report.mcp_session : null
  return isRecord(bound) && bound.contract === 'mcp-session-binding-v1' && bound.version === 1
}
