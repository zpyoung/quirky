import type { InboxItemInput } from '../../shared/avatar/avatar-types'
import { isAvatarChatReport } from './avatar-chat-follow-up'

/** An internal merge follow-up, separate from the person's merge update. */
export function isAvatarPullRequestReport(item: Pick<InboxItemInput, 'kind' | 'source'>): boolean {
  return item.kind === 'finished' && item.source.kind === 'pull-request'
}

/** A report wakes the avatar, but is never a question or notification for the person. */
export function isAvatarFollowUpReport(item: Pick<InboxItemInput, 'kind' | 'source'>): boolean {
  return isAvatarChatReport(item) || isAvatarPullRequestReport(item)
}
