import React, { useMemo, useState } from 'react'
import { FolderKanban, MessageSquare } from 'lucide-react'
import { usePRBotAuthorOverrides } from '@/lib/pr-bot-author-overrides'
import {
  getPRCommentAudienceEmptyLabel,
  getPrCommentAudienceFilters
} from '@/lib/pr-comment-audience-labels'
import { cn } from '@/lib/utils'
import { translate } from '@/i18n/i18n'
import type {
  GitHubIssueTimelineItem,
  PRComment
} from '../../../../../../shared/github/comment-types'
import {
  filterPRCommentsByAudience,
  getPRCommentAudienceCounts,
  type PRCommentAudienceFilter
} from '../../../../../../shared/pr-comment-audience'
import { getPRCommentGroupId, groupPRComments } from '../../../../../../shared/pr-comment-groups'
import { ConversationCommentCard } from './comment-card'
import { ConversationCommentGroup } from './comment-group'
import type { ConversationThread } from './conversation-thread'
import { getIssueConversationEntries } from './issue-conversation-entries'
import { ConversationTimelineActivity } from './timeline-activity'

function ConversationHeading({
  icon: Icon,
  label,
  count
}: {
  icon: typeof MessageSquare
  label: string
  count: number
}): React.JSX.Element {
  return (
    <div className="flex items-center gap-2 pt-1">
      <Icon className="size-4 text-muted-foreground" />
      <span className="text-[13px] font-medium text-foreground">{label}</span>
      {count > 0 ? (
        <span className="rounded-full border border-border/50 bg-muted/30 px-1.5 py-0.5 text-[11px] tabular-nums text-muted-foreground">
          {count}
        </span>
      ) : null}
    </div>
  )
}

function ConversationEmpty({
  centered = false,
  children
}: {
  centered?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div
      className={cn(
        'rounded-lg border border-dashed border-border/50 px-3 py-6 text-left text-[13px] text-muted-foreground',
        centered && 'text-center'
      )}
    >
      {children}
    </div>
  )
}

/** An issue's comments and timeline events in one chronological list. */
export function IssueActivity({
  comments,
  timelineItems,
  thread
}: {
  comments: PRComment[]
  timelineItems: GitHubIssueTimelineItem[]
  thread: ConversationThread
}): React.JSX.Element {
  const entries = useMemo(
    () => getIssueConversationEntries(comments, timelineItems),
    [comments, timelineItems]
  )
  return (
    <>
      <ConversationHeading
        icon={FolderKanban}
        label={translate('auto.components.GitHubItemDialog.timeline.activity', 'Activity')}
        count={entries.length}
      />
      {entries.length === 0 ? (
        <ConversationEmpty>
          {translate('auto.components.GitHubItemDialog.timeline.noActivity', 'No activity yet.')}
        </ConversationEmpty>
      ) : (
        <div className="flex min-w-0 flex-col gap-3">
          {entries.map((entry) =>
            entry.kind === 'comment' ? (
              <ConversationCommentCard key={entry.id} comment={entry.comment} thread={thread} />
            ) : (
              <ConversationTimelineActivity key={entry.id} activity={entry.activity} />
            )
          )}
        </div>
      )}
    </>
  )
}

/** A pull request's comments, threaded and filterable by who wrote them. */
export function PullRequestComments({
  comments,
  thread
}: {
  comments: PRComment[]
  thread: ConversationThread
}): React.JSX.Element {
  const [filter, setFilter] = useState<PRCommentAudienceFilter>('all')
  const botAuthorOverrides = usePRBotAuthorOverrides()
  const counts = useMemo(
    () => getPRCommentAudienceCounts(comments, botAuthorOverrides),
    [botAuthorOverrides, comments]
  )
  const groups = useMemo(
    () => groupPRComments(filterPRCommentsByAudience(comments, filter, botAuthorOverrides)),
    [botAuthorOverrides, comments, filter]
  )
  const changeFilter = (next: PRCommentAudienceFilter): void => {
    setFilter(next)
    const { replyingTo } = thread
    const visible = filterPRCommentsByAudience(comments, next, botAuthorOverrides)
    if (replyingTo !== null && !visible.some((comment) => comment.id === replyingTo)) {
      // Why: the filter hides this comment's reply form, so it must not reappear empty later.
      thread.onToggleReply(replyingTo)
    }
  }
  return (
    <>
      <ConversationHeading
        icon={MessageSquare}
        label={translate('auto.components.PullRequestPage.3463d10a63', 'Comments')}
        count={comments.length}
      />
      {comments.length > 0 ? (
        <div className="grid grid-cols-3 rounded-lg border border-border/50 bg-background p-0.5">
          {getPrCommentAudienceFilters().map((option) => {
            const isActive = filter === option.value
            return (
              <button
                key={option.value}
                type="button"
                className={cn(
                  'flex h-8 items-center justify-center gap-1 rounded-md px-2 text-[12px] font-medium text-muted-foreground transition-colors',
                  isActive && 'bg-muted text-foreground'
                )}
                aria-pressed={isActive}
                onClick={() => changeFilter(option.value)}
              >
                <span>{option.label}</span>
                <span className="tabular-nums">{counts[option.value]}</span>
              </button>
            )
          })}
        </div>
      ) : null}
      {comments.length === 0 ? (
        <ConversationEmpty>
          {translate('auto.components.PullRequestPage.d2d589556c', 'No comments yet.')}
        </ConversationEmpty>
      ) : groups.length === 0 ? (
        <ConversationEmpty centered>{getPRCommentAudienceEmptyLabel(filter)}</ConversationEmpty>
      ) : (
        <div className="flex min-w-0 flex-col gap-3">
          {groups.map((group) => (
            <ConversationCommentGroup
              key={getPRCommentGroupId(group)}
              group={group}
              thread={thread}
            />
          ))}
        </div>
      )}
    </>
  )
}
