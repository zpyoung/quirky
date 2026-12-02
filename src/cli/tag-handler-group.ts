import type { HandlerGroup } from './handler-group-manifest'

export const TAG_HANDLER_GROUP: HandlerGroup = {
  name: 'tag',
  keys: ['tag list', 'tag create', 'tag color', 'tag delete'],
  load: async () => (await import('./handlers/tag.js')).TAG_HANDLERS
}
