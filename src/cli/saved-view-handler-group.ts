import type { HandlerGroup } from './handler-group-manifest'

export const SAVED_VIEW_HANDLER_GROUP: HandlerGroup = {
  name: 'saved-view',
  keys: ['view list', 'view show'],
  load: async () => (await import('./handlers/saved-view.js')).SAVED_VIEW_HANDLERS
}
