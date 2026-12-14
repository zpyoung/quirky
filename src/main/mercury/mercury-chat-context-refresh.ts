// A resumed Mercury session keeps the tool owners its prompt was frozen with, and an owner names
// Quirky's tool bridge by its endpoint, which a new owner or a new Quirky process mints afresh. So
// a session recorded before that is bound MCP tools is refreshed once on the owner it attaches
// to, before it starts new work there.

import { MercuryChatUnavailableError, type MercuryLive } from './mercury-chat-contract'
import type { MercuryPolicyDocument } from './mercury-execution-policy'
import type { MercuryStoredSession } from './mercury-session-store'

export const MERCURY_CONTEXT_REFRESH_METHOD = 'session.context.refresh'

/**
 * One chat's prompt refresh. It is due only when a session recorded before attaches to an owner
 * this chat hasn't refreshed on, and runs only while the session's bound policy grants MCP tools.
 * It runs once the chat is idle, and new work that would start at once waits for it: an owner
 * that can't or won't refresh refuses that work rather than running it without its tools.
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
  async whenIdle(
    live: MercuryLive,
    sessionId: string,
    record: MercuryStoredSession,
    policy: MercuryPolicyDocument | null
  ): Promise<void> {
    const idle =
      record.prompts.length === 0 && record.admissions.every((a) => a.state === 'terminal')
    if (idle) {
      await this.run(live, sessionId, policy).catch(() => {})
    }
  }

  /** Before new work that starts at once: refreshes if one is due, and refuses it if it can't. */
  async beforeNewWork(
    live: MercuryLive,
    sessionId: string,
    policy: MercuryPolicyDocument | null
  ): Promise<void> {
    await this.run(live, sessionId, policy)
  }

  private async run(
    live: MercuryLive,
    sessionId: string,
    policy: MercuryPolicyDocument | null
  ): Promise<void> {
    const owner = this.dueOn
    const mcpBound = policy?.tools.some((tool) => tool.source.startsWith('mcp:')) ?? false
    // a session without MCP tools has no bridge to lose; one bound later still finds it due
    if (owner === null || !mcpBound) {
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
