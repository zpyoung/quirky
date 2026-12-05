import type { ChatBlock } from '../../chat/chat-turns'
import { AvatarActionRow } from './AvatarActionRow'
import { AvatarBatchCard } from './AvatarBatchCard'
import { AvatarDayDivider } from './AvatarDayDivider'
import { AvatarRefreshedDivider } from './AvatarRefreshedDivider'
import { AvatarRuleConfirm } from './AvatarRuleConfirm'
import { AvatarRuleSuggestion } from './AvatarRuleSuggestion'
import { AvatarSettledRow } from './AvatarSettledRow'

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
      return <AvatarDayDivider dayStart={block.dayStart} recap={block.recap} />
    case 'avatar-action':
      return <AvatarActionRow entry={block.entry} />
    case 'avatar-batch':
      return <AvatarBatchCard itemIds={block.itemIds} items={block.items} />
    case 'avatar-settled':
      return <AvatarSettledRow entry={block.entry} reopened={block.reopened} />
    case 'avatar-refreshed':
      return <AvatarRefreshedDivider at={block.at} />
    case 'avatar-rule-suggestion':
      return <AvatarRuleSuggestion rule={block.rule} />
    case 'avatar-rule-confirm':
      return <AvatarRuleConfirm rule={block.rule} />
  }
}
