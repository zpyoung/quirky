// A resumed Mercury session keeps the tool owners its prompt was frozen with, and an owner names
// Quirky's tool bridge by its endpoint, which a new owner or a new Quirky process mints afresh. So
// a session recorded before is refreshed once on the owner it attaches to, before its next turn.

import { MercuryChatUnavailableError, type MercuryLive } from './mercury-chat-contract'

export const MERCURY_CONTEXT_REFRESH_METHOD = 'session.context.refresh'

/**
 * One chat's prompt refresh. It is due only when a session recorded before attaches to an owner
 * this chat hasn't refreshed on; it runs once the chat is idle, and a turn waits for it: an
 * owner that can't or won't refresh refuses the turn rather than running it without its tools.
 */
export class MercuryChatContextRefresh {
  private adoptedOn: string | null = null
  private dueOn: string | null = null

  /**
   * The chat attached its session on `live`. One it made just now freezes this owner's bridge;
   * one it recorded before needs a refresh unless this chat already refreshed it on this owner.
   */
  attachedSession(live: MercuryLive, recordedBefore: boolean): void {
    const owner = live.lease.instanceId
    if (!recordedBefore) {
      this.adoptedOn = owner
    }
    this.dueOn = this.adoptedOn === owner ? null : owner
  }

  /** Refreshes now if one is due and the chat is idle; one that can't run stays due. */
  async whenIdle(live: MercuryLive, sessionId: string, idle: boolean): Promise<void> {
    if (idle) {
      await this.run(live, sessionId).catch(() => {})
    }
  }

  /** Before a turn: refreshes if one is due, and refuses the turn if it can't. */
  async beforeTurn(live: MercuryLive, sessionId: string): Promise<void> {
    await this.run(live, sessionId)
  }

  private async run(live: MercuryLive, sessionId: string): Promise<void> {
    const owner = this.dueOn
    if (owner === null) {
      return
    }
    if (owner !== live.lease.instanceId) {
      throw new MercuryChatUnavailableError('context_refresh_owner_changed')
    }
    if (!live.connection.offers.methods.has(MERCURY_CONTEXT_REFRESH_METHOD)) {
      throw new MercuryChatUnavailableError('context_refresh_unsupported')
    }
    const answer = await live.connection.request(MERCURY_CONTEXT_REFRESH_METHOD, {
      session_id: sessionId
    })
    if (answer.status !== 'refresh_pending' || answer.session_id !== sessionId) {
      throw new MercuryChatUnavailableError('context_refresh_unconfirmed')
    }
    if (this.dueOn === owner) {
      this.adoptedOn = owner
      this.dueOn = null
    }
  }
}
