import { CheckCircle2, ExternalLink, GitPullRequest, XCircle } from 'lucide-react'
import {
  chatReviewNoticeUrl,
  type ChatReviewNotice
} from '../../../../../shared/native-chat-review'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { translate } from '@/i18n/i18n'
import { useChatTurnEnv } from '../turn/chat-turn-env'

export function ChatReviewCard({ notice }: { notice: ChatReviewNotice }): React.JSX.Element {
  const { markdown } = useChatTurnEnv()
  const number = notice.review.number
  const url = chatReviewNoticeUrl(notice)
  if (notice.kind === 'opened') {
    const label =
      notice.review.provider === 'gitlab'
        ? translate(
            'components.chat.review.mergeRequestOpened',
            'Merge request !{{number}} opened',
            { number }
          )
        : translate('components.chat.review.pullRequestOpened', 'Pull request #{{number}} opened', {
            number
          })
    return (
      <Card
        className="flex min-w-0 flex-row items-center gap-2 px-3 py-2 text-card-foreground"
        data-chat-review="opened"
      >
        <GitPullRequest aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <div className="break-words text-sm font-medium">{notice.title || label}</div>
          {notice.title ? <div className="text-xs text-muted-foreground">{label}</div> : null}
        </div>
        <Button
          variant="ghost"
          size="xs"
          onClick={() => markdown.onOpenLink(url)}
          className="shrink-0"
        >
          {translate('components.chat.review.open', 'Open')}
          <ExternalLink className="size-3" />
        </Button>
      </Card>
    )
  }

  const label =
    notice.verdict === 'passed'
      ? translate('components.chat.review.checksPassed', 'CI passed for #{{number}}', { number })
      : notice.verdict === 'failed'
        ? translate('components.chat.review.checksFailed', 'CI failed for #{{number}}', { number })
        : translate('components.chat.review.checksCancelled', 'CI cancelled for #{{number}}', {
            number
          })
  const Icon = notice.verdict === 'passed' ? CheckCircle2 : XCircle

  return (
    <Button
      variant="ghost"
      size="xs"
      onClick={() => markdown.onOpenLink(url)}
      className="h-auto min-h-6.5 max-w-full justify-start whitespace-normal px-2 py-1 text-left text-chat-foreground-faint hover:bg-accent/20"
      data-chat-review={notice.verdict}
      aria-label={`${label} (${notice.head.slice(0, 7)})`}
    >
      <Icon className="size-3.5 shrink-0" />
      <span>{label}</span>
      <span className="font-mono text-3xs">{notice.head.slice(0, 7)}</span>
      <ExternalLink className="size-3 shrink-0" />
    </Button>
  )
}
