import type { HandlerGroup } from '../handler-group-manifest'

export const CHAT_HANDLER_GROUPS: HandlerGroup[] = [
  {
    name: 'chat',
    keys: [
      'chat list',
      'chat create',
      'chat resume',
      'chat send',
      'chat cancel',
      'chat rewind',
      'chat clear',
      'chat history',
      'chat options get',
      'chat options set',
      'chat requests',
      'chat respond'
    ],
    load: async () => (await import('./chat.js')).CHAT_HANDLERS
  },
  {
    name: 'chat-fresh-start',
    keys: ['chat fresh-start'],
    load: async () => (await import('./chat-fresh-start.js')).CHAT_FRESH_START_HANDLERS
  },
  {
    name: 'chat-mentions',
    keys: ['chat ping', 'chat handles', 'chat handle'],
    load: async () => (await import('./chat-mentions.js')).CHAT_MENTION_HANDLERS
  }
]
