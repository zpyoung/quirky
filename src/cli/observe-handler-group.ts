import type { HandlerGroup } from './handler-group-manifest'

export const OBSERVE_HANDLER_GROUP: HandlerGroup = {
  name: 'observe',
  keys: [
    'observe enable',
    'observe status',
    'observe history',
    'observe cost',
    'observe stop',
    'observe erase',
    'observe retention-list',
    'observe retention-inspect',
    'observe retention-set',
    'observe retention-clear'
  ],
  load: async () => (await import('./handlers/observe.js')).OBSERVE_HANDLERS
}
