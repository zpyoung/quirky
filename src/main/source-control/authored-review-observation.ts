import type { BotReviewObservation } from '../../shared/bots/bot-review'
import type { ForgeProviderId } from './forge-provider'

export const AUTHORED_REVIEW_PAGE_SIZE = 6
export const AUTHORED_REVIEW_MAX_PAGES = 20

export type AuthoredReview = BotReviewObservation & { number: number }
export type AuthoredReviewPage = {
  provider: ForgeProviderId
  host: string
  project: string
  projectId: string
  accountId: string
  reviews: AuthoredReview[]
  next: string | null
}

export type AuthoredReviewCursor = { provider: ForgeProviderId; value: string }

export function isReviewHead(value: string | undefined | null): value is string {
  return value != null && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(value)
}
