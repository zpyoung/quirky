import type { NativeChatTurnRowKind } from '../../../../shared/native-chat-turn-layout'
import type { ChatBlock } from './chat-turns'

/** How the turn layout places a block: an open ask or Open marker waits on the owner. */
export function chatBlockRowKind(block: ChatBlock): {
  kind: NativeChatTurnRowKind
  durationMs?: number
} {
  switch (block.type) {
    case 'prose':
      return { kind: 'prose' }
    case 'reasoning':
      return block.durationMs === undefined
        ? { kind: 'reasoning' }
        : { kind: 'reasoning', durationMs: block.durationMs }
    case 'activity':
      return { kind: 'work' }
    case 'ask':
      return { kind: block.item.body.resolution.state === 'pending' ? 'pending-ask' : 'card' }
    case 'avatar-bot-draft':
      return { kind: 'pending-ask' }
    case 'plan':
      return { kind: block.item.body.status === 'waiting' ? 'pending-ask' : 'card' }
    case 'brainstorm-step':
      return { kind: block.item.body.state === 'open' ? 'pending-ask' : 'card' }
    case 'open-point':
      return { kind: block.item.body.state === 'open' ? 'pending-ask' : 'card' }
    case 'peer-card':
    case 'debate-round':
    case 'mention':
    case 'changes':
    case 'error':
    case 'file-change':
    case 'fork':
    case 'mode':
    case 'skill-use':
    case 'status':
    case 'switch':
    case 'test-result':
    case 'visual':
    case 'agents':
    case 'workstream-activity':
    case 'workstream-decision-batch':
    case 'workstream-settled-for-you':
    case 'avatar-day':
    case 'avatar-action':
    case 'avatar-settled':
    case 'avatar-refreshed':
    case 'avatar-rule-confirm':
    case 'avatar-batch':
    case 'avatar-rule-suggestion':
      return { kind: 'card' }
  }
}
