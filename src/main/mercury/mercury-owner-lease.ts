// What callers hold while an owner serves them: a lease that mints one-use tickets, takes holds
// against idle reclaim, and is retired once when its owner stops serving it.

import { randomUUID } from 'node:crypto'
import type { MercuryIncompatibility } from '../../shared/mercury-runtime'
import type {
  MercuryOwnerExit,
  MercuryOwnerIdentity,
  MercurySessionTicket
} from './mercury-owner-process'
import type { MercuryRuntimeFeatures } from './mercury-runtime-capabilities'

export type MercuryUnavailableReason =
  | MercuryIncompatibility
  | 'not-installed'
  | 'store-incompatible'
  | 'start-failed'
  | 'crash-loop'
  | 'stopping'
  | 'profile-in-use'

export class MercuryRuntimeUnavailableError extends Error {
  constructor(
    readonly reason: MercuryUnavailableReason,
    message: string
  ) {
    super(message)
  }
}

export type MercuryRetirementReason =
  | 'crashed'
  | 'idle'
  | 'upgrade'
  | 'removed'
  | 'quit'
  | 'activation-failed'
  /** Paused, reset, archived or its key changed: callers stay down until the owner acts. */
  | 'revoked'

export type MercuryRetirement = { reason: MercuryRetirementReason }

/** A caller's claim on one running owner. Retired leases refuse tickets; every release is idempotent. */
export type MercuryOwnerLease = {
  readonly profileId: string
  readonly instanceId: string
  readonly authorityEpoch: number
  readonly runtimeVersion: string
  readonly websocketUrl: string
  /** The owner process's pid, so a chat on it can record which process it ran on. */
  readonly ownerPid?: number | null
  /** The negotiated capabilities of the owner behind this lease; fixed for its lifetime. */
  readonly runtime: MercuryRuntimeFeatures
  readonly retired: boolean
  /** A fresh one-use native ticket with private profile authority (30 s), redeemed in main only. */
  mintPrivateTicket(): Promise<MercurySessionTicket>
  /** Keeps the owner from idle reclaim while unsettled work, approvals or unknown outcomes exist. */
  hold(reason: string): () => void
  /** Called once when the owner behind this lease stops serving it. */
  onRetired(listener: (retirement: MercuryRetirement) => void): () => void
  release(): void
}

export type MercuryOwnerHandle = {
  readonly identity: MercuryOwnerIdentity
  readonly pid?: number | undefined
  readonly exited: Promise<MercuryOwnerExit>
  readonly running: boolean
  mintSessionTicket(): Promise<MercurySessionTicket>
  drain(graceMs: number): Promise<'drained' | 'terminated'>
  terminate(): Promise<void>
}

export type RunningOwner = {
  handle: MercuryOwnerHandle
  version: string
  folder: string
  leases: Set<Lease>
  holds: Map<string, string>
  expectedExit: boolean
  idleTimer: ReturnType<typeof setTimeout> | null
  /** Ends this launch's relay route; idempotent. */
  revokeProvider?: () => void
}

export class Lease implements MercuryOwnerLease {
  retired = false
  private released = false
  private readonly listeners = new Set<(retirement: MercuryRetirement) => void>()
  private readonly holdIds = new Set<string>()

  constructor(
    private readonly owner: RunningOwner,
    private readonly onHoldsChanged: () => void
  ) {}

  get profileId(): string {
    return this.owner.handle.identity.profileId
  }
  get instanceId(): string {
    return this.owner.handle.identity.instanceId
  }
  get authorityEpoch(): number {
    return this.owner.handle.identity.authorityEpoch
  }
  get runtimeVersion(): string {
    return this.owner.version
  }
  get websocketUrl(): string {
    return this.owner.handle.identity.websocketUrl
  }
  get ownerPid(): number | null {
    return this.owner.handle.pid ?? null
  }
  get runtime(): MercuryRuntimeFeatures {
    return this.owner.handle.identity.runtime
  }

  async mintPrivateTicket(): Promise<MercurySessionTicket> {
    if (this.retired || this.released) {
      throw new MercuryRuntimeUnavailableError(
        'stopping',
        'This Mercury owner no longer serves the lease.'
      )
    }
    const ticket = await this.owner.handle.mintSessionTicket()
    // a retirement or release during the mint fences the ticket too
    if (this.retired || this.released || ticket.instanceId !== this.instanceId) {
      throw new MercuryRuntimeUnavailableError(
        'stopping',
        'This Mercury owner no longer serves the lease.'
      )
    }
    return ticket
  }

  hold(reason: string): () => void {
    if (this.retired || this.released) {
      return () => {}
    }
    const id = randomUUID()
    this.holdIds.add(id)
    this.owner.holds.set(id, reason)
    this.onHoldsChanged()
    return () => {
      if (this.holdIds.delete(id)) {
        this.owner.holds.delete(id)
        this.onHoldsChanged()
      }
    }
  }

  onRetired(listener: (retirement: MercuryRetirement) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  release(): void {
    if (this.released) {
      return
    }
    this.released = true
    this.dropHolds()
    this.owner.leases.delete(this)
    this.onHoldsChanged()
  }

  retire(retirement: MercuryRetirement): void {
    if (this.retired) {
      return
    }
    this.retired = true
    this.dropHolds()
    this.owner.leases.delete(this)
    const listeners = [...this.listeners]
    this.listeners.clear()
    for (const listener of listeners) {
      try {
        listener(retirement)
      } catch (error) {
        console.warn('[mercury] a retirement listener failed:', error)
      }
    }
  }

  private dropHolds(): void {
    for (const id of this.holdIds) {
      this.owner.holds.delete(id)
    }
    this.holdIds.clear()
  }
}

export function profileInUse(): MercuryRuntimeUnavailableError {
  return new MercuryRuntimeUnavailableError(
    'profile-in-use',
    'Another Mercury process is using this profile, such as one from another Quirky. Quit it or wait for it to stop, then try again.'
  )
}
