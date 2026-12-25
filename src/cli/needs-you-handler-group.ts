import type { HandlerGroup } from './handler-group-manifest'

export const NEEDS_YOU_HANDLER_GROUP: HandlerGroup = {
  name: 'needs-you',
  keys: ['needs-you list'],
  load: async () => (await import('./handlers/needs-you.js')).NEEDS_YOU_HANDLERS
}
