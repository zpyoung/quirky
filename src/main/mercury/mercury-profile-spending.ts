// Each profile's spending as you set and see it: limits, the unattended opt-in, a per-turn cap, the
// estimates they are checked against, and the spend a single turn is allowed.

import type {
  MercurySpendControls,
  MercurySpendMode,
  MercurySpendPeriod,
  MercurySpendProfileSummary,
  MercurySpendSummary
} from '../../shared/mercury-spend'
import type { MercuryConnection } from '../../shared/mercury-connections'
import type { MercuryModel } from '../../shared/mercury-profiles'
import type { MercuryProfileSlot } from './mercury-profile-registry'
import type {
  MercurySpendLedger,
  MercurySpendTrigger,
  MercuryUnresolvedSpend
} from './mercury-spend-ledger'
import { mercurySpendTurn, type MercurySubmissionSpend } from './mercury-spend-turn'

export type MercuryTurnBudget = {
  assignmentId: string | null
  capMicros: number | null
  parentGrantHash: string | null
}

/** What stops every turn on a profile from spending, yours included. */
export type MercurySpendBlock =
  | { reason: 'spend-limit-reached'; retryAt: number }
  | { reason: 'spend-record-unavailable' }

export type MercuryProfileSpendingDeps = {
  ledger: MercurySpendLedger
  profileKey: (slot: MercuryProfileSlot) => string
  model: (slot: MercuryProfileSlot) => MercuryModel
  /** Active managed connection for the slot when present. */
  connection?: (slot: MercuryProfileSlot) => MercuryConnection | undefined
  /** The route the profile's owner runs on now, or null before it launched. */
  launchId: (profileKey: string) => string | null
  notify: () => void
}

export class MercuryProfileSpending {
  /** What each profile's owner last showed it can do; unknown until it first connects. */
  private readonly modes = new Map<string, MercurySpendMode>()

  constructor(private readonly deps: MercuryProfileSpendingDeps) {}

  /** What the profile's owner showed when it last qualified. */
  noteOwnerMode(profileKey: string, hard: boolean): void {
    this.modes.set(profileKey, hard ? 'hard' : 'unmetered')
    if (hard) {
      this.deps.ledger.markHardRequired(profileKey)
    }
  }

  /** Whether any dollar limit (profile, shared, or per-turn cap) applies to this profile now. */
  limitApplies(
    slot: MercuryProfileSlot,
    billing = this.deps.connection?.(slot)?.billing.kind
  ): boolean {
    if (billing === 'flat') {
      return false
    }
    const profileKey = this.deps.profileKey(slot)
    try {
      return (
        this.deps.ledger.hasEnforcedLimit(profileKey) ||
        this.deps.ledger.controls(profileKey).turnLimitMicros !== null
      )
    } catch {
      return true
    }
  }

  /** Whether work you didn't send may spend on this profile now. */
  unattendedReady(slot: MercuryProfileSlot): boolean {
    const profileKey = this.deps.profileKey(slot)
    try {
      const controls = this.deps.ledger.controls(profileKey)
      const isFlat = this.deps.connection?.(slot)?.billing.kind === 'flat'
      return (
        this.modes.get(profileKey) === 'hard' &&
        controls.unattended &&
        !controls.paused &&
        (isFlat || this.deps.ledger.hasEnforcedLimit(profileKey))
      )
    } catch {
      return false
    }
  }

  /** Why no call on this profile may reserve now, or null when one may. Apart from the unattended
   *  opt-in, which only work you didn't send needs. */
  block(slot: MercuryProfileSlot): MercurySpendBlock | null {
    try {
      const profileKey = this.deps.profileKey(slot)
      if (this.deps.connection?.(slot)?.billing.kind === 'flat') {
        // even a subscription needs the durable pause and authorization record
        this.deps.ledger.controls(profileKey)
        return null
      }
      const until = this.deps.ledger.exhaustedUntil(profileKey)
      return until === null ? null : { reason: 'spend-limit-reached', retryAt: until }
    } catch {
      return { reason: 'spend-record-unavailable' }
    }
  }

  /** The profile's calls still holding spend, from the record alone; null when it can't be read. */
  unresolved(slot: MercuryProfileSlot): MercuryUnresolvedSpend | null {
    try {
      return this.deps.ledger.unresolved(this.deps.profileKey(slot))
    } catch {
      return null
    }
  }

  summary(slots: readonly MercuryProfileSlot[]): MercurySpendSummary {
    const { ledger } = this.deps
    return {
      currency: 'USD',
      provider: slots.some((slot) => {
        const connection = this.deps.connection?.(slot)
        return connection && connection.provider !== 'anthropic'
      })
        ? 'mixed'
        : 'anthropic',
      priceVersion: ledger.priceVersion,
      shared: ledger.totals(null),
      profiles: slots.map((slot) => this.profile(slot))
    }
  }

  /** A limit you set for one profile, or for all of them when `slot` is null. */
  setLimit(
    slot: MercuryProfileSlot | null,
    period: MercurySpendPeriod,
    amountMicros: number | null,
    expectedMicros: number | null
  ): void {
    const scope =
      slot === null
        ? ({ scope: 'shared' } as const)
        : ({ scope: 'profile', profileKey: this.deps.profileKey(slot) } as const)
    if (!this.deps.ledger.setLimit(scope, period, amountMicros, expectedMicros)) {
      throw new Error('That limit changed since you looked; review it again.')
    }
    this.deps.notify()
  }

  setControls(
    slot: MercuryProfileSlot,
    revision: number,
    change: Partial<Pick<MercurySpendControls, 'unattended' | 'turnLimitMicros'>>
  ): MercurySpendProfileSummary {
    const next = this.deps.ledger.setControls(this.deps.profileKey(slot), revision, change)
    if (next === null) {
      throw new Error('These spending settings changed since you looked; review them again.')
    }
    this.deps.notify()
    return this.profile(slot)
  }

  /** Mirrors the profile's pause into the record, which refuses new calls in every process. */
  setPaused(slot: MercuryProfileSlot, paused: boolean): void {
    const profileKey = this.deps.profileKey(slot)
    const { ledger } = this.deps
    if (ledger.setControls(profileKey, ledger.controls(profileKey).revision, { paused }) === null) {
      throw new Error('Spending settings changed while pausing; try again.')
    }
  }

  turn(
    slot: MercuryProfileSlot,
    turnKey: string,
    trigger: MercurySpendTrigger,
    budget: MercuryTurnBudget | null
  ): MercurySubmissionSpend {
    const profileKey = this.deps.profileKey(slot)
    const connection = this.deps.connection?.(slot)
    return mercurySpendTurn({
      ledger: this.deps.ledger,
      profileKey,
      launchId: () => this.deps.launchId(profileKey),
      actor: slot.role === 'bot' ? `bot:${slot.botId}` : 'avatar',
      role: slot.role,
      trigger,
      turnKey,
      model: connection ? connection.model : this.deps.model(slot),
      ...(connection ? { provider: connection.provider, billing: connection.billing } : {}),
      assignmentId: budget?.assignmentId ?? null,
      parentGrantHash: budget?.parentGrantHash ?? null,
      capMicros: budget?.capMicros ?? null,
      onMode: (hard) => this.noteOwnerMode(profileKey, hard)
    })
  }

  private profile(slot: MercuryProfileSlot): MercurySpendProfileSummary {
    const profileKey = this.deps.profileKey(slot)
    const controls = this.deps.ledger.controls(profileKey)
    const connection = this.deps.connection?.(slot)
    const periods = this.deps.ledger.totals(profileKey)
    const periodUnknown = periods.some((period) => Boolean(period.unknownCost))
    const connectionUnknown =
      connection?.billing.kind === 'token' &&
      !this.deps.ledger.hasKnownPrice(connection.provider, connection.model, connection.billing)
    const unknownCost = periodUnknown || connectionUnknown
    return {
      profileKey,
      mode: this.modes.get(profileKey) ?? (controls.hardRequired ? 'hard' : 'unmetered'),
      controls,
      periods,
      unattendedReady: this.unattendedReady(slot),
      ...(connection
        ? { billing: connection.billing, unknownCost }
        : unknownCost
          ? { unknownCost: true }
          : {})
    }
  }
}
