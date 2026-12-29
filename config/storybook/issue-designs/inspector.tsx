import { useState } from 'react'
import { Bot, FileCode2, MessageSquare, UserRound } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import type { IssueDetail } from '../../../plugins/issues/src/issue-types'
import { KindIcon, kindLabel, LabelChip, MoveMenu, PriorityIcon } from './issue-parts'
import type { DesignProps } from './model'

const date = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric' })

type InspectorProps = Pick<DesignProps, 'move' | 'comment'> & { detail: IssueDetail }

export function IssueInspector({ detail, move, comment }: InspectorProps) {
  const [draft, setDraft] = useState('')
  const { issue, activity } = detail
  const comments = activity.filter((entry) => entry.type === 'comment')
  return (
    <div className="space-y-6 px-5 py-6 text-sm sm:px-8 sm:py-8">
      <header className="space-y-3">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <KindIcon kind={issue.kind} />
          {kindLabel[issue.kind]}
          <span className="border-l pl-2 font-mono">{issue.id}</span>
          <span className="ml-auto">Filed {date.format(issue.createdAt)}</span>
        </div>
        <h2
          id="issue-title"
          className="text-xl leading-snug font-semibold text-balance wrap-anywhere"
        >
          {issue.title}
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <div className="rounded-md border bg-card">
            <MoveMenu issue={issue} move={move} />
          </div>
          <span className="mr-1 flex items-center gap-1.5 text-xs capitalize">
            <PriorityIcon priority={issue.priority} />
            {issue.priority === 'none' ? 'No priority' : issue.priority}
          </span>
          {issue.labels.map((label) => (
            <LabelChip key={label.name} label={label} />
          ))}
        </div>
      </header>
      <div className="space-y-3">
        <p className="leading-relaxed whitespace-pre-wrap wrap-anywhere">
          {issue.description || 'No description.'}
        </p>
        {issue.location && (
          <div className="flex items-center gap-2 font-mono text-xs text-muted-foreground">
            <FileCode2 className="size-3.5 shrink-0" aria-hidden />
            <span className="wrap-anywhere">
              {issue.location.path}
              {issue.location.line && `:${issue.location.line}`}
            </span>
          </div>
        )}
      </div>
      <section aria-label="Discussion" className="space-y-4 border-t pt-5">
        <h3 className="flex items-center gap-2 font-medium">
          <MessageSquare className="size-4 text-muted-foreground" aria-hidden />
          Discussion<span className="text-xs text-muted-foreground">{comments.length}</span>
        </h3>
        {comments.map(({ id, actor, at, body }) => {
          const Icon = actor.kind === 'human' ? UserRound : Bot
          return (
            <article key={id} id={`comment-${id}`} className="flex items-start gap-3">
              <span className="grid size-7 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground">
                <Icon className="size-4" aria-hidden />
              </span>
              <div className="min-w-0 space-y-1">
                <div className="flex items-center gap-2 text-xs">
                  <strong className="font-medium">
                    {actor.kind === 'human' ? 'You' : actor.kind === 'agent' ? actor.tool : 'Agent'}
                  </strong>
                  <time dateTime={new Date(at).toISOString()} className="text-muted-foreground">
                    {date.format(at)}
                  </time>
                </div>
                <p className="leading-relaxed whitespace-pre-wrap wrap-anywhere">{body}</p>
              </div>
            </article>
          )
        })}
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault()
            if (!draft.trim()) {
              return
            }
            comment(draft.trim())
            setDraft('')
          }}
        >
          <Textarea
            id="issue-comment"
            aria-label="Comment"
            placeholder="Write a comment…"
            maxLength={20000}
            rows={2}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
          <div className="flex justify-end">
            <Button size="sm" variant="secondary" disabled={!draft.trim()}>
              Add comment
            </Button>
          </div>
        </form>
      </section>
    </div>
  )
}
