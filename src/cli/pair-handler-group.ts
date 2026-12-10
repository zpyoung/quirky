import type { HandlerGroup } from './handler-group-manifest'

export const PAIR_HANDLER_GROUP: HandlerGroup = {
  name: 'pair',
  keys: ['pair'],
  load: async () => (await import('./handlers/pair.js')).PAIR_HANDLERS
}
