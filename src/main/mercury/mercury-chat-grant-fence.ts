// Takes a chat's grants back on the owner as soon as their source narrows them, such as a bot
// assignment canceled while its chat is attached; binds otherwise run only on attach and on a
// stale report, never per turn.

import type { MercuryLive } from './mercury-chat-contract'
import { mercuryDigest, type MercuryPolicyDocument } from './mercury-execution-policy'

/** What a chat lends its fence: what it has bound now, and how to bind its grants as they are. */
export type MercuryGrantFenceChat = {
  /** The live connection, session and bound document, or null while the chat isn't bound. */
  bound(): { live: MercuryLive; sessionId: string; policy: MercuryPolicyDocument } | null
  bindNow(live: MercuryLive, sessionId: string): Promise<MercuryPolicyDocument>
  adopt(policy: MercuryPolicyDocument | null): void
}

/**
 * One chat's revocations, in order. A revocation takes the bound policy back on the owner and
 * binds again from the grants as they are then; a bind planned before a revocation is taken back
 * as soon as it lands; and a send waits for `settled`, so none leaves under a policy being revoked.
 */
export class MercuryChatGrantFence {
  private epoch = 0
  private revoking: Promise<void> | null = null
  private readonly revoked = new Set<string>()

  constructor(private readonly chat: MercuryGrantFenceChat) {}

  /** Whether a report names a policy this chat took back itself, which is no outage. */
  revokedHere(digest: string | null): boolean {
    return digest !== null && this.revoked.has(digest)
  }

  /** Resolves once no revocation is running; it never rejects. */
  async settled(): Promise<void> {
    await this.revoking?.catch(() => {})
  }

  /** Binds the grants as they are now, again for as long as a revocation arrives meanwhile. */
  async bind(live: MercuryLive, sessionId: string): Promise<MercuryPolicyDocument> {
    const epoch = this.epoch
    const document = await this.chat.bindNow(live, sessionId)
    if (epoch === this.epoch) {
      return document
    }
    await this.revokeOnOwner(live, sessionId, document, 'grants_narrowed')
    return this.bind(live, sessionId)
  }

  /** Takes the bound policy back and binds the current grants; a chat not bound needs nothing. */
  revoke(reason: string): Promise<void> {
    this.epoch += 1
    const run = (this.revoking ?? Promise.resolve())
      .catch(() => {})
      .then(() => this.revokeBound(reason))
    this.revoking = run
    const clear = (): void => {
      if (this.revoking === run) {
        this.revoking = null
      }
    }
    run.then(clear, clear)
    return run
  }

  private async revokeBound(reason: string): Promise<void> {
    const bound = this.chat.bound()
    if (bound === null) {
      return
    }
    this.chat.adopt(null)
    await this.revokeOnOwner(bound.live, bound.sessionId, bound.policy, reason)
    this.chat.adopt(await this.bind(bound.live, bound.sessionId))
  }

  private async revokeOnOwner(
    live: MercuryLive,
    sessionId: string,
    document: MercuryPolicyDocument,
    reason: string
  ): Promise<void> {
    const digest = mercuryDigest(document)
    this.revoked.add(digest)
    try {
      await live.connection.request('session.policy.revoke', {
        session_id: sessionId,
        policy_digest: digest,
        reason
      })
    } catch (error) {
      // a binding lasts only as long as its connection, so closing it is the revocation that can't fail
      live.connection.close('policy_revoke_failed')
      throw error
    }
  }
}
