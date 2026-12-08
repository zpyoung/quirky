// Keeps two agents from pinging each other forever. Every agent send carries a hop count, and a
// send past the hop limit or the rate cap is refused. The state is in memory: a restart resets it,
// which errs toward delivering.

import type { AgentMentionOrigin } from '../../../shared/agent-mention-types'

export const AGENT_MENTION_MAX_HOPS = 6
export const AGENT_MENTION_INHERIT_WINDOW_MS = 10 * 60_000
export const AGENT_MENTION_RATE_WINDOW_MS = 60_000
export const AGENT_MENTION_MAX_PER_PAIR = 8
export const AGENT_MENTION_MAX_PER_SENDER = 30
const MAX_REMEMBERED_PINGS = 4_096

/** A party key: `session:<root id>` or `terminal:<handle>`. */
export type AgentMentionPartyKey = string

export type AgentMentionPingRecord = {
  pingId: string
  from: AgentMentionPartyKey
  to: AgentMentionPartyKey
  origin: AgentMentionOrigin
  hop: number
}

export type AgentMentionGuardRefusal = { kind: 'loop' | 'rate'; message: string }

export class AgentMentionLoopGuard {
  private readonly pings = new Map<string, AgentMentionPingRecord>()
  private readonly lastInbound = new Map<AgentMentionPartyKey, { hop: number; at: number }>()
  private readonly sends: { from: AgentMentionPartyKey; to: AgentMentionPartyKey; at: number }[] =
    []

  constructor(private readonly now: () => number = Date.now) {}

  lookup(pingId: string): AgentMentionPingRecord | null {
    return this.pings.get(pingId) ?? null
  }

  /**
   * The hop a send carries. A person's send is 0. A reply is one past the ping it answers; a fresh
   * agent ping is one past the last ping its sender received in the inherit window, else 1.
   */
  hopFor(args: {
    origin: AgentMentionOrigin
    from: AgentMentionPartyKey
    answering: AgentMentionPingRecord | null
  }): number {
    if (args.origin === 'user') {
      return 0
    }
    if (args.answering) {
      return args.answering.hop + 1
    }
    const inbound = this.lastInbound.get(args.from)
    return inbound && this.now() - inbound.at <= AGENT_MENTION_INHERIT_WINDOW_MS
      ? inbound.hop + 1
      : 1
  }

  /** Null when an agent send may go; a person's send always may. */
  refusal(args: {
    origin: AgentMentionOrigin
    from: AgentMentionPartyKey
    to: AgentMentionPartyKey
    hop: number
  }): AgentMentionGuardRefusal | null {
    if (args.origin === 'user') {
      return null
    }
    if (args.hop > AGENT_MENTION_MAX_HOPS) {
      return {
        kind: 'loop',
        message: `Quirky stopped this ping: it is ${args.hop} hops from the person's last message (the limit is ${AGENT_MENTION_MAX_HOPS}). Stop pinging and ask the user how to continue.`
      }
    }
    this.pruneSends()
    const fromSender = this.sends.filter((send) => send.from === args.from)
    if (fromSender.filter((send) => send.to === args.to).length >= AGENT_MENTION_MAX_PER_PAIR) {
      return {
        kind: 'rate',
        message: `Quirky stopped this ping: ${AGENT_MENTION_MAX_PER_PAIR} pings to the same agent in a minute is the limit. Stop pinging and ask the user how to continue.`
      }
    }
    if (fromSender.length >= AGENT_MENTION_MAX_PER_SENDER) {
      return {
        kind: 'rate',
        message: `Quirky stopped this ping: ${AGENT_MENTION_MAX_PER_SENDER} pings in a minute is the limit. Stop pinging and ask the user how to continue.`
      }
    }
    return null
  }

  /** Records a delivered send: its ping, the rate window, and what the receiver inherits. */
  recordDelivered(record: AgentMentionPingRecord): void {
    this.pings.delete(record.pingId)
    this.pings.set(record.pingId, record)
    while (this.pings.size > MAX_REMEMBERED_PINGS) {
      const oldest = this.pings.keys().next().value
      if (oldest === undefined) {
        break
      }
      this.pings.delete(oldest)
    }
    const at = this.now()
    if (record.origin === 'agent') {
      this.sends.push({ from: record.from, to: record.to, at })
    }
    this.lastInbound.set(record.to, { hop: record.hop, at })
  }

  private pruneSends(): void {
    const cutoff = this.now() - AGENT_MENTION_RATE_WINDOW_MS
    while (this.sends.length > 0 && this.sends[0].at <= cutoff) {
      this.sends.shift()
    }
  }
}
