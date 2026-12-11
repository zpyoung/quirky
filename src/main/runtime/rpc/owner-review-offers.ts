import { randomUUID } from 'node:crypto'
import { BoundedMap } from '../../../shared/bounded-map'

const REVIEW_TTL_MS = 5 * 60_000
const MAX_OFFERS = 256

export class OwnerReviewOffers<T> {
  private readonly offers = new BoundedMap<string, { token: string; value: T; expiresAt: number }>({
    maxEntries: MAX_OFFERS
  })

  issue(key: string, value: T): string {
    const now = Date.now()
    for (const [scope, entry] of this.offers.entries()) {
      if (entry.expiresAt <= now) {
        this.offers.delete(scope)
      }
    }
    const token = randomUUID()
    this.offers.set(key, { token, value, expiresAt: now + REVIEW_TTL_MS })
    return token
  }

  take(key: string, token: string | undefined, matches?: (value: T) => boolean): T | undefined {
    const offer = this.offers.peek(key)
    if (
      !offer ||
      offer.token !== token ||
      offer.expiresAt <= Date.now() ||
      matches?.(offer.value) === false
    ) {
      return undefined
    }
    this.clear(key)
    return offer.value
  }

  clear(key: string): void {
    this.offers.delete(key)
  }
}
