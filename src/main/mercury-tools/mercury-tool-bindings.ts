// The MCP sessions Quirky bound to Mercury chats, one per policy bind. Each holds only the digest of
// a fresh capability Quirky sent on that bind, so no reusable secret is kept, and a capability is
// never accepted twice. A binding serves discovery while provisional and effects only once the
// owner proved the exact policy; a turn's call ids are single use.

import { createHash } from 'node:crypto'
import type { MercuryProfileSlot } from '../mercury/mercury-profile-registry'
import type { MercuryToolRole, MercuryToolScope } from './mercury-tool-contract'

const MAX_BINDINGS = 512
const MAX_SEEN_CAPABILITIES = 65_536
const MAX_CALLS_PER_TURN = 4096

export type MercuryToolBinding = {
  profileKey: string
  role: MercuryToolRole
  slot: MercuryProfileSlot
  /** The owner's session id, as Mercury-Session names it. */
  mercurySessionId: string
  /** The Quirky chat the session belongs to. */
  chatKey: string
  scope: MercuryToolScope
  policyDigest: string
  /** The exact tools the bound grant names, by the name the bridge serves. */
  tools: ReadonlySet<string>
}

type Entry = MercuryToolBinding & {
  state: 'provisional' | 'active'
  calls: Map<string, Set<string>>
}

export function capabilityDigest(capability: string): string {
  return createHash('sha256').update(capability, 'utf8').digest('hex')
}

export class MercuryToolBindings {
  private readonly entries = new Map<string, Entry>()
  /** Every capability digest ever registered in this process, so none is accepted again. */
  private readonly seen = new Set<string>()

  /** Registers a bind's capability before the bind; false when it is reused or there is no room. */
  register(capability: string, binding: MercuryToolBinding): boolean {
    const digest = capabilityDigest(capability)
    if (
      this.seen.has(digest) ||
      this.seen.size >= MAX_SEEN_CAPABILITIES ||
      this.entries.size >= MAX_BINDINGS
    ) {
      return false
    }
    this.seen.add(digest)
    this.entries.set(digest, { ...binding, state: 'provisional', calls: new Map() })
    return true
  }

  /** The owner proved this bind: it now supersedes every earlier binding of the same chat. */
  activate(capability: string): void {
    const digest = capabilityDigest(capability)
    const entry = this.entries.get(digest)
    if (!entry) {
      return
    }
    for (const [other, binding] of this.entries) {
      if (other !== digest && binding.chatKey === entry.chatKey) {
        this.entries.delete(other)
      }
    }
    entry.state = 'active'
  }

  revoke(capability: string): void {
    this.entries.delete(capabilityDigest(capability))
  }

  revokeChat(chatKey: string): void {
    for (const [digest, binding] of this.entries) {
      if (binding.chatKey === chatKey) {
        this.entries.delete(digest)
      }
    }
  }

  revokeProfile(profileKey: string): void {
    for (const [digest, binding] of this.entries) {
      if (binding.profileKey === profileKey) {
        this.entries.delete(digest)
      }
    }
  }

  /** The binding all three session headers name together, or null. */
  find(
    capability: string,
    mercurySessionId: string,
    policyDigest: string
  ): (MercuryToolBinding & { state: 'provisional' | 'active' }) | null {
    const entry = this.entries.get(capabilityDigest(capability))
    if (!entry || entry.mercurySessionId !== mercurySessionId) {
      return null
    }
    return entry.policyDigest === policyDigest ? entry : null
  }

  /** Spends one call id of a turn; false when it was used before or the turn is out of room. */
  spendCall(
    capability: string,
    turnId: string,
    callId: string,
    liveTurns: (turn: string) => boolean
  ): boolean {
    const entry = this.entries.get(capabilityDigest(capability))
    if (!entry) {
      return false
    }
    for (const turn of entry.calls.keys()) {
      if (!liveTurns(turn)) {
        entry.calls.delete(turn)
      }
    }
    let calls = entry.calls.get(turnId)
    if (!calls) {
      calls = new Set()
      entry.calls.set(turnId, calls)
    }
    const digest = capabilityDigest(callId)
    if (calls.has(digest) || calls.size >= MAX_CALLS_PER_TURN) {
      return false
    }
    calls.add(digest)
    return true
  }
}
