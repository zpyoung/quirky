import React from 'react'
import { ExternalLink, MessageSquarePlus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import CommentMarkdown from '@/components/sidebar/CommentMarkdown'
import { cn } from '@/lib/utils'
import {
  PR_COMMENT_OPEN_AUTHOR_CLASS,
  PR_COMMENT_RESOLVED_AUTHOR_CLASS,
  PR_COMMENT_RESOLVED_CONTAINER_CLASS
} from '@/lib/pr-comment-resolution-classes'
import { formatRelativeTime } from '@/components/github/work-item-state-presentation'
import { CommentCodeContext } from '@/components/github/CommentCodeContext'
import { CommentReactions } from '@/components/github/CommentReactions'
import { GitHubUserAvatar } from '@/components/github/github-user-avatar'
import { translate } from '@/i18n/i18n'
import type { PRComment } from '../../../../../../shared/github/comment-types'
import { loadPRFileContents } from '../file-content'
import type { ConversationThread } from './conversation-thread'
import { CommentReplyForm } from './reply-form'

export function ConversationCommentCard({
  comment,
  isReply = false,
  thread
}: {
  comment: PRComment
  isReply?: boolean
  thread: ConversationThread
}): React.JSX.Element {
  return (
    <div
      className={cn(
        'min-w-0 overflow-hidden rounded-lg border border-border/40 bg-card shadow-xs',
        isReply && 'ml-6 max-w-[calc(100%-1.5rem)]',
        comment.isResolved && PR_COMMENT_RESOLVED_CONTAINER_CLASS
      )}
    >
      <div className="flex min-w-0 items-center gap-2 border-b border-border/40 px-3 py-2">
        <GitHubUserAvatar
          login={comment.author}
          avatarUrl={comment.authorAvatarUrl}
          title={comment.author}
          className="size-5"
        />
        <span
          className={cn(
            'min-w-0 truncate text-[13px] font-semibold',
            comment.isResolved ? PR_COMMENT_RESOLVED_AUTHOR_CLASS : PR_COMMENT_OPEN_AUTHOR_CLASS
          )}
        >
          {comment.author}
        </span>
        <span className="shrink-0 text-[12px] text-muted-foreground">
          · {formatRelativeTime(comment.createdAt)}
        </span>
        {comment.path && (
          <span className="min-w-0 truncate font-mono text-[11px] text-muted-foreground/70">
            {comment.path.split('/').pop()}
            {comment.line
              ? translate('auto.components.PullRequestPage.34b9f7c264', ':L{{value0}}', {
                  value0: comment.line
                })
              : ''}
          </span>
        )}
        {comment.isResolved && (
          <span className="rounded-full border border-border/60 bg-muted/40 px-1.5 py-0.5 text-[11px] text-muted-foreground">
            {translate('auto.components.PullRequestPage.76b2a0ac5b', 'resolved')}
          </span>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-xs"
                className="size-7"
                onClick={() => thread.onToggleReply(comment.id)}
                aria-label={translate(
                  'auto.components.PullRequestPage.d6c6679de7',
                  'Reply to comment'
                )}
              >
                <MessageSquarePlus className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              {translate('auto.components.PullRequestPage.d6c6679de7', 'Reply to comment')}
            </TooltipContent>
          </Tooltip>
          {comment.url && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="size-7"
                  onClick={() => window.api.shell.openUrl(comment.url)}
                  aria-label={translate(
                    'auto.components.PullRequestPage.0ac19bb52e',
                    'Open comment on GitHub'
                  )}
                >
                  <ExternalLink className="size-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                {translate('auto.components.PullRequestPage.0ac19bb52e', 'Open comment on GitHub')}
              </TooltipContent>
            </Tooltip>
          )}
        </div>
      </div>
      <div className="min-w-0 px-3 py-2">
        <CommentCodeContext
          comment={comment}
          repoPath={thread.repoPath}
          repoId={thread.repoId}
          sourceContext={thread.sourceContext}
          prNumber={thread.itemNumber}
          prRepo={thread.prRepo}
          files={thread.files}
          headSha={thread.headSha}
          baseSha={thread.baseSha}
          loadPRFileContents={loadPRFileContents}
        />
        <CommentMarkdown
          content={comment.body}
          attachmentImageUrls={comment.attachmentImageUrls}
          variant="document"
          githubRepo={thread.markdownGitHubRepo}
          className="min-w-0 max-w-full overflow-hidden break-words text-[13px] leading-relaxed [&_a]:break-all [&_code]:break-words [&_pre]:max-w-full"
        />
        <CommentReactions reactions={comment.reactions} />
        {thread.replyingTo === comment.id && (
          <CommentReplyForm
            className="mt-3"
            placeholder={
              comment.path
                ? translate(
                    'auto.components.PullRequestPage.408e634fbb',
                    'Reply in this review thread'
                  )
                : translate('auto.components.PullRequestPage.31a7b202f2', 'Reply to @{{value0}}', {
                    value0: comment.author
                  })
            }
            richEditor={thread.richEditor}
            mentionOptions={thread.mentionOptions}
            onCancel={() => thread.onToggleReply(comment.id)}
            onSubmit={(replyBody) => thread.onSubmitReply(comment, replyBody)}
          />
        )}
      </div>
    </div>
  )
}
