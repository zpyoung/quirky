import type { AdmissionClass, AdmissionSlotKind, AdmissionWaiter } from './git-admission-state'
import type { GitAdmissionTier } from './rpc-contract/git-admission-tier-params'

type SelectedWaiter = {
  waiter: AdmissionWaiter
  slotKind: AdmissionSlotKind
}

const TIERS = ['interactive', 'status', 'background'] as const
/** A Set keeps arrival order and removes an aborted waiter in constant time. */
type TierLanes = Record<GitAdmissionTier, Set<AdmissionWaiter>>
const createTierLanes = (): TierLanes => ({
  interactive: new Set(),
  status: new Set(),
  background: new Set()
})

export class GitAdmissionWaiterQueue {
  private readonly lanes: Record<AdmissionClass, TierLanes> = {
    general: createTierLanes(),
    network: createTierLanes(),
    checkout: createTierLanes()
  }

  get count(): number {
    let count = 0
    for (const lanes of Object.values(this.lanes)) {
      for (const tier of TIERS) {
        count += lanes[tier].size
      }
    }
    return count
  }

  enqueue(waiter: AdmissionWaiter): void {
    this.lanes[waiter.admissionClass][waiter.tier].add(waiter)
  }

  dequeue(waiter: AdmissionWaiter): void {
    this.lanes[waiter.admissionClass][waiter.tier].delete(waiter)
  }

  snapshot(): AdmissionWaiter[] {
    return (['general', 'network', 'checkout'] as const)
      .flatMap((admissionClass) => TIERS.flatMap((tier) => [...this.lanes[admissionClass][tier]]))
      .sort((left, right) => left.id - right.id)
  }

  nextFitting(
    admissionClass: AdmissionClass,
    effectiveTier: (waiter: AdmissionWaiter) => number,
    allowBase: boolean,
    allowHeadroom: boolean,
    abort: (waiter: AdmissionWaiter) => void
  ): SelectedWaiter | null {
    while (true) {
      const candidates: SelectedWaiter[] = []
      if (allowBase) {
        // Aging preserves order within a raw tier, so only its oldest head can win.
        for (const tier of TIERS) {
          const waiter = this.head(admissionClass, tier)
          if (waiter) {
            candidates.push({ waiter, slotKind: 'base' })
          }
        }
      }
      if (allowHeadroom) {
        const waiter = this.head(admissionClass, 'interactive')
        if (waiter) {
          candidates.push({ waiter, slotKind: 'headroom' })
        }
      }
      const selected = candidates.sort(
        (left, right) =>
          effectiveTier(left.waiter) - effectiveTier(right.waiter) ||
          left.waiter.id - right.waiter.id ||
          (left.slotKind === 'base' ? -1 : 1)
      )[0]
      if (!selected || !selected.waiter.signal?.aborted) {
        return selected ?? null
      }
      abort(selected.waiter)
    }
  }

  private head(
    admissionClass: AdmissionClass,
    tier: GitAdmissionTier
  ): AdmissionWaiter | undefined {
    return this.lanes[admissionClass][tier].values().next().value
  }
}
