// Binds a chat's execution policy on the connection it is attached on. The owner refuses every turn
// of an unbound session, and a binding lasts only as long as that connection, so this runs on each
// attach and again whenever the owner reports the binding invalidated.

import { MercuryChatUnavailableError, type MercuryLive } from './mercury-chat-contract'
import {
  mercuryInventoryMatches,
  mercuryPolicyBound,
  mercuryPolicyDocument,
  readMercuryPolicyReport,
  type MercuryPolicyDocument,
  type MercuryPolicyGrant
} from './mercury-execution-policy'

/** Binds `grant` for `sessionId` at the live owner's generation; anything short of the exact
 *  document reported active refuses the chat. */
export async function bindMercuryChatPolicy(
  live: MercuryLive,
  grant: MercuryPolicyGrant,
  sessionId: string
): Promise<MercuryPolicyDocument> {
  const document = mercuryPolicyDocument(grant, {
    profileId: live.lease.profileId,
    sessionId,
    authorityEpoch: live.lease.authorityEpoch
  })
  const report = await live.connection.request('session.policy.bind', {
    session_id: sessionId,
    policy: document
  })
  if (!mercuryPolicyBound(report, document)) {
    throw new MercuryChatUnavailableError(
      readMercuryPolicyReport(report).reason ?? 'policy_unavailable'
    )
  }
  if (!mercuryInventoryMatches(report, document)) {
    throw new MercuryChatUnavailableError('inventory_mismatch')
  }
  return document
}
