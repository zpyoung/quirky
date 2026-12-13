// A lease over the scripted Mercury owner, as the runtime manager hands one out: it mints the
// owner's one-use tickets, counts holds and can be retired the way a crashed owner's lease is.

import type { MercuryOwnerLease, MercuryRetirement } from '../mercury-owner-lease'
import type { MercurySessionTicket } from '../mercury-owner-readiness'
import {
  negotiateMercuryRuntime,
  type MercuryRuntimeFeatures
} from '../mercury-runtime-capabilities'
import { fakeDescription } from './fake-mercury-discovery'

export type FakeLeaseOwner = {
  readonly profileId: string
  readonly instanceId: string
  readonly authorityEpoch: number
  readonly websocketUrl: string
  readonly describeOverride: (described: Record<string, unknown>) => Record<string, unknown>
  /** Stands in for a manager that negotiated a different set than the owner later describes. */
  readonly negotiatedOverride: (runtime: MercuryRuntimeFeatures) => MercuryRuntimeFeatures
  issueTicket(): MercurySessionTicket
}

/** A lease as the runtime manager hands one out, over the fake's current owner identity. */
export class FakeLease implements MercuryOwnerLease {
  retired = false
  released = false
  readonly holds = new Map<symbol, string>()
  private readonly listeners = new Set<(retirement: MercuryRetirement) => void>()
  readonly instanceId: string
  readonly authorityEpoch: number
  readonly runtime: MercuryRuntimeFeatures

  constructor(private readonly gateway: FakeLeaseOwner) {
    this.instanceId = gateway.instanceId
    this.authorityEpoch = gateway.authorityEpoch
    // negotiated once, as the manager's readiness proof does for the owner's lifetime
    this.runtime = gateway.negotiatedOverride(
      negotiateMercuryRuntime(gateway.describeOverride(fakeDescription(gateway)))
    )
  }

  get profileId(): string {
    return this.gateway.profileId
  }
  get runtimeVersion(): string {
    return '0.3.0'
  }
  get websocketUrl(): string {
    return this.gateway.websocketUrl
  }

  async mintPrivateTicket(): Promise<MercurySessionTicket> {
    // the manager fences a lease whose owner is gone, as a restarted owner's is
    if (this.retired || this.released || this.gateway.instanceId !== this.instanceId) {
      throw new Error('This Mercury owner no longer serves the lease.')
    }
    return this.gateway.issueTicket()
  }

  hold(reason: string): () => void {
    const id = Symbol(reason)
    this.holds.set(id, reason)
    return () => this.holds.delete(id)
  }

  onRetired(listener: (retirement: MercuryRetirement) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  release(): void {
    this.released = true
    this.holds.clear()
  }

  retire(retirement: MercuryRetirement): void {
    this.retired = true
    this.holds.clear()
    for (const listener of Array.from(this.listeners)) {
      listener(retirement)
    }
  }
}
