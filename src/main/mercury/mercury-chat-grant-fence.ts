// Takes a chat's grants back on the owner as soon as their source narrows them, such as a bot
// assignment canceled while its chat is attached; binds otherwise run only on attach and on a
// stale report, never per turn.

import type { MercuryLive } from './mercury-chat-contract'
import type { MercuryPolicyDocument } from './mercury-execution-policy'
import { MercuryRpcError } from './mercury-native-connection'

/** What a chat lends its fence: what it has bound now, and how to bind its grants as they are. */
export type MercuryGrantFenceChat = {
  /** The live connection, session and bound document, or null while the chat isn't bound. */
  bound(): { live: MercuryLive; sessionId: string; policy: MercuryPolicyDocument } | null
  /** Binds the grants as they are now, at a revision above `floor`. */
  bindNow(live: MercuryLive, sessionId: string, floor: number): Promise<MercuryPolicyDocument>
  adopt(policy: MercuryPolicyDocument | null): void
  /** Ends the chat's tool-bridge bindings, so a call already at the bridge can't run on them. */
  revokeTools(): Promise<void>
}

/**
 * One chat's binds and revocations, one at a time. A revocation takes back the exact revision bound
 * and binds again from the grants as they are then, strictly higher; a bind planned before a
 * revocation is taken back before anything else runs; and a send waits for `settled`, so none
 * leaves under a policy being revoked.
 */
export class MercuryChatGrantFence {
  private epoch = 0
  private boundAtEpoch = -1
  private floor = 0
  private queue: Promise<void> = Promise.resolve()
  private revoking: Promise<void> | null = null

  constructor(private readonly chat: MercuryGrantFenceChat) {}

  /** Resolves once no revocation is running; it never rejects. */
  async settled(): Promise<void> {
    await this.revoking?.catch(() => {})
  }

  /** Binds the grants as they are now, after any bind or revocation already under way. */
  bind(live: MercuryLive, sessionId: string): Promise<MercuryPolicyDocument> {
    return this.serially(() => this.bindCurrent(live, sessionId))
  }

  /** Takes the bound revision back and binds the current grants; a chat not bound needs nothing. */
  revoke(reason: string): Promise<void> {
    const target = (this.epoch += 1)
    const run = this.serially(() => this.revokeBound(target, reason))
    this.revoking = run
    const clear = (): void => {
      if (this.revoking === run) {
        this.revoking = null
      }
    }
    run.then(clear, clear)
    return run
  }

  private serially<T>(op: () => Promise<T>): Promise<T> {
    const run = this.queue.then(op)
    this.queue = run.then(
      () => {},
      () => {}
    )
    return run
  }

  private async bindCurrent(live: MercuryLive, sessionId: string): Promise<MercuryPolicyDocument> {
    const epoch = this.epoch
    const document = await this.chat.bindNow(live, sessionId, this.floor)
    this.floor = Math.max(this.floor, document.revision)
    if (epoch === this.epoch) {
      this.boundAtEpoch = epoch
      return document
    }
    // planned on grants a revocation has since narrowed
    await this.revokeOnOwner(live, sessionId, document.revision, 'grants_narrowed')
    return this.bindCurrent(live, sessionId)
  }

  private async revokeBound(target: number, reason: string): Promise<void> {
    const bound = this.chat.bound()
    if (bound === null || this.boundAtEpoch >= target) {
      return
    }
    this.chat.adopt(null)
    await this.revokeOnOwner(bound.live, bound.sessionId, bound.policy.revision, reason)
    this.chat.adopt(await this.bindCurrent(bound.live, bound.sessionId))
  }

  /**
   * Revokes exactly `revision`, which the owner checks against its binding, so this can never
   * take back a newer one. A refusal means the owner holds another binding or none, which the
   * strictly higher bind that follows replaces; no answer at all closes the connection.
   */
  private async revokeOnOwner(
    live: MercuryLive,
    sessionId: string,
    revision: number,
    reason: string
  ): Promise<void> {
    await this.chat.revokeTools()
    try {
      await live.connection.request('session.policy.revoke', { session_id: sessionId, revision })
    } catch (error) {
      if (error instanceof MercuryRpcError) {
        return
      }
      // a binding lasts only as long as its connection, so closing it is the revocation that can't fail
      live.connection.close('policy_revoke_failed')
      throw new Error(`Mercury did not confirm revoking a policy (${reason}).`, { cause: error })
    }
  }
}
