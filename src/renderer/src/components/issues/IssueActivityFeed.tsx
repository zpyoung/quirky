import { useState } from 'react'
import { translate } from '@/i18n/i18n'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import CommentMarkdown from '@/components/sidebar/CommentMarkdown'
import {
  ISSUE_CANCEL_REASONS,
  ISSUE_STATUSES,
  type IssueActivity
} from '../../../../shared/issues/issue-types'
import {
  formatIssueAge,
  issueActorLabel,
  issueCancelReasonLabel,
  issueStatusLabel
} from './issue-display'

function changedFieldNames(activity: IssueActivity): string {
  return Object.keys(activity.to ?? {}).join(', ')
}

function changeText(activity: IssueActivity): string {
  const who = issueActorLabel(activity.actor)
  const age = formatIssueAge(activity.at)
  switch (activity.type) {
    case 'created':
      return translate('issues.activity.created', '{{who}} filed this · {{age}}', { who, age })
    case 'converted':
      return translate('issues.activity.converted', 'Converted from the old ledger · {{age}}', {
        age
      })
    case 'status': {
      const status = ISSUE_STATUSES.find((candidate) => candidate === activity.to?.status)
      const reason = ISSUE_CANCEL_REASONS.find(
        (candidate) => candidate === activity.to?.cancelReason
      )
      return translate(
        'issues.activity.status',
        'Moved to {{status}} by {{who}}{{reason}} · {{age}}',
        {
          status: status ? issueStatusLabel(status) : '',
          who,
          reason: reason ? ` (${issueCancelReasonLabel(reason)})` : '',
          age
        }
      )
    }
    case 'edit':
      return translate('issues.activity.edit', '{{who}} edited {{fields}} · {{age}}', {
        who,
        fields: changedFieldNames(activity),
        age
      })
    case 'relation':
      return translate('issues.activity.relation', '{{who}} changed relations · {{age}}', {
        who,
        age
      })
    case 'link':
      return translate('issues.activity.link', '{{who}} changed linked work · {{age}}', {
        who,
        age
      })
    case 'claim':
      return translate('issues.activity.claim', '{{who}} started work · {{age}}', { who, age })
    case 'undo':
      return translate('issues.activity.undo', 'Restored by {{who}} · {{age}}', { who, age })
    case 'workflow':
      return activity.body ?? ''
    case 'comment':
      return ''
  }
}

type IssueActivityFeedProps = {
  activity: readonly IssueActivity[]
  disabled: boolean
  onComment: (body: string) => Promise<void>
}

/** Comments and change rows for one issue, oldest first, with a comment box below. */
export function IssueActivityFeed({
  activity,
  disabled,
  onComment
}: IssueActivityFeedProps): React.JSX.Element {
  const [body, setBody] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (): Promise<void> => {
    const trimmed = body.trim()
    if (!trimmed || sending) {
      return
    }
    setSending(true)
    try {
      await onComment(trimmed)
      setBody('')
      setError(null)
    } catch (commentError) {
      setError(commentError instanceof Error ? commentError.message : String(commentError))
    } finally {
      setSending(false)
    }
  }

  return (
    <section
      aria-label={translate('issues.activity.title', 'Activity')}
      className="flex flex-col gap-2"
    >
      <h3 className="text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
        {translate('issues.activity.title', 'Activity')}
      </h3>
      <ol className="flex flex-col gap-1.5">
        {activity.map((entry) =>
          entry.type === 'comment' ? (
            <li key={entry.id} className="rounded-md border border-border bg-card p-2 text-sm">
              <p className="mb-1 text-xs text-muted-foreground">
                <span className="font-medium text-foreground">{issueActorLabel(entry.actor)}</span>
                {' · '}
                {formatIssueAge(entry.at)}
              </p>
              <CommentMarkdown content={entry.body ?? ''} variant="compact" />
            </li>
          ) : (
            <li key={entry.id} className="text-xs text-muted-foreground">
              {changeText(entry)}
            </li>
          )
        )}
      </ol>
      <Textarea
        value={body}
        disabled={disabled}
        rows={3}
        placeholder={translate('issues.activity.commentPlaceholder', 'Leave a comment…')}
        aria-label={translate('issues.activity.commentLabel', 'Comment')}
        onChange={(event) => setBody(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault()
            void submit()
          }
        }}
      />
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
      <Button
        size="sm"
        variant="secondary"
        className="self-end"
        disabled={disabled || sending || !body.trim()}
        onClick={() => void submit()}
      >
        {translate('issues.activity.comment', 'Comment')}
      </Button>
    </section>
  )
}
