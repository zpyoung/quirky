import type { ChatBlock } from '../../chat/chat-turns'

export type AvatarChatBlock = Extract<
  ChatBlock,
  {
    type:
      | 'avatar-day'
      | 'avatar-action'
      | 'avatar-batch'
      | 'avatar-settled'
      | 'avatar-refreshed'
      | 'avatar-rule-suggestion'
      | 'avatar-rule-confirm'
  }
>

const AVATAR_BLOCK_TYPES: ReadonlySet<ChatBlock['type']> = new Set([
  'avatar-day',
  'avatar-action',
  'avatar-batch',
  'avatar-settled',
  'avatar-refreshed',
  'avatar-rule-suggestion',
  'avatar-rule-confirm'
])

export function isAvatarBlock(block: ChatBlock): block is AvatarChatBlock {
  return AVATAR_BLOCK_TYPES.has(block.type)
}

/** One of the rows Quirky draws in the avatar's chat from its own state. */
export function AvatarBlockView({ block }: { block: AvatarChatBlock }): React.JSX.Element | null {
  switch (block.type) {
    case 'avatar-day':
    case 'avatar-action':
    case 'avatar-batch':
    case 'avatar-settled':
    case 'avatar-refreshed':
    case 'avatar-rule-suggestion':
    case 'avatar-rule-confirm':
      return null
  }
}
