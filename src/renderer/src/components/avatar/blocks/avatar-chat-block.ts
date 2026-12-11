import type { AvatarDayRecap } from '../../../../../shared/avatar/avatar-timeline'
import type {
  AvatarLogEntry,
  AvatarRule,
  InboxItem
} from '../../../../../shared/avatar/avatar-types'
import type { BotDraft } from '../../../../../shared/bots/bot-types'

export type AvatarChatBlock =
  | { type: 'avatar-day'; dayStart: number; recap: AvatarDayRecap }
  | { type: 'avatar-action'; entry: AvatarLogEntry }
  | { type: 'avatar-batch'; batchId: string; at: number; itemIds: string[]; items: InboxItem[] }
  | { type: 'avatar-bot-draft'; draft: BotDraft }
  | { type: 'avatar-settled'; entry: AvatarLogEntry; reopened: boolean }
  | { type: 'avatar-refreshed'; itemId: string; at: number }
  | { type: 'avatar-rule-suggestion'; rule: AvatarRule }
  | { type: 'avatar-rule-confirm'; rule: AvatarRule }
