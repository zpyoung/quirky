import type { HandlerGroup } from './handler-group-manifest'

export const AVATAR_HANDLER_GROUP: HandlerGroup = {
  name: 'avatar',
  keys: ['avatar state', 'avatar log', 'avatar rules'],
  load: async () => (await import('./handlers/avatar.js')).AVATAR_HANDLERS
}
