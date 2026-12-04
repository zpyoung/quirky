import type { HandlerGroup } from './handler-group-manifest'

export const REVIEW_HANDLER_GROUP: HandlerGroup = {
  name: 'review',
  keys: ['review show', 'review checks', 'review failures', 'review merge'],
  load: async () => (await import('./handlers/review.js')).REVIEW_HANDLERS
}
