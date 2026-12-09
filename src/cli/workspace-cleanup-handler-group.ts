import type { HandlerGroup } from './handler-group-manifest'

export const WORKSPACE_CLEANUP_HANDLER_GROUP: HandlerGroup = {
  name: 'workspace-cleanup',
  keys: ['workspace cleanup preview', 'workspace cleanup run', 'workspace cleanup report'],
  load: async () => (await import('./handlers/workspace-cleanup.js')).WORKSPACE_CLEANUP_HANDLERS
}
