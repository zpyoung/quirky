import { useCallback, useEffect, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { translate } from '@/i18n/i18n'
import type { MercuryLearning } from '@/runtime/use-mercury-learning'
import type {
  MercuryLearningStatus,
  MercurySkillHistory,
  MercurySkillReview,
  MercurySkillReviewOrigin,
  MercurySkillReviewSummary
} from '../../../../shared/mercury-learning'
import type { MercuryProfileTarget } from '../../../../shared/mercury-profiles'

export type MercuryShareDestination = { target: MercuryProfileTarget; label: string }

const ORIGIN_TEXT: Record<MercurySkillReviewOrigin, () => string> = {
  agent_authored: () =>
    translate('components.mercury-learning.originAgentAuthored', 'Drafted by the agent'),
  user_taught: () =>
    translate('components.mercury-learning.originUserTaught', 'Drafted from what you taught'),
  refined: () =>
    translate('components.mercury-learning.originRefined', 'A refinement of an existing skill'),
  consolidation: () =>
    translate('components.mercury-learning.originConsolidation', 'Merged from existing skills'),
  imported: () =>
    translate('components.mercury-learning.originImported', 'Imported from another profile'),
  operator: () => translate('components.mercury-learning.originOperator', 'Proposed from Settings'),
  settled: () => translate('components.mercury-learning.originSettled', 'Already decided'),
  unknown: () =>
    translate(
      'components.mercury-learning.originUnknown',
      'Mercury didn’t record how this was proposed'
    )
}

function reviewProvenance(review: MercurySkillReviewSummary): string {
  const origin = ORIGIN_TEXT[review.origin]()
  return review.sessionId
    ? translate('components.mercury-learning.originInChat', '{{origin}}, in chat {{session}}', {
        origin,
        session: review.sessionId
      })
    : origin
}

type Props = {
  status: MercuryLearningStatus
  learning: MercuryLearning
  destinations: MercuryShareDestination[]
}

function errorText(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught)
}

function destinationValue(target: MercuryProfileTarget): string {
  return target.role === 'bot' ? `bot:${target.botId}` : 'avatar'
}

/**
 * A profile's skill reviews: each one shows every file before and after, what SKILL.md asks to
 * use, which files aren't plain text, and where a shared skill came from. Approving names the
 * revision you read, so a review that moved under you is refused, never applied.
 */
export function MercurySkillReviews({ status, learning, destinations }: Props): React.JSX.Element {
  const [reviews, setReviews] = useState<MercurySkillReviewSummary[] | null>(null)
  const [open, setOpen] = useState<MercurySkillReview | null>(null)
  const [history, setHistory] = useState<MercurySkillHistory | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const { target, read, call } = learning

  const list = useCallback(async () => {
    try {
      const result = await read<{ reviews: MercurySkillReviewSummary[] }>(
        'mercuryLearning.skillReviews',
        { target }
      )
      setReviews(result.reviews)
      setError(null)
    } catch (caught) {
      setError(errorText(caught))
    }
  }, [read, target])

  useEffect(() => {
    void list()
  }, [list])

  const act = (work: () => Promise<unknown>): void => {
    setBusy(true)
    setError(null)
    void work()
      .catch((caught: unknown) => setError(errorText(caught)))
      .finally(() => {
        setBusy(false)
        void list()
      })
  }

  const openReview = (proposalId: string): void =>
    act(async () =>
      setOpen(await read<MercurySkillReview>('mercuryLearning.skillReview', { target, proposalId }))
    )

  const openHistory = (name: string): void =>
    act(async () =>
      setHistory(await read<MercurySkillHistory>('mercuryLearning.skillHistory', { target, name }))
    )

  return (
    <section className="flex flex-col gap-2" data-testid="mercury-skill-reviews">
      <h5 className="text-xs font-medium text-muted-foreground">
        {translate('components.mercury-learning.skills', 'Skill reviews')}
      </h5>
      {reviews === null ? null : reviews.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {translate('components.mercury-learning.noReviews', 'No skill reviews yet.')}
        </p>
      ) : (
        <ul className="flex flex-col gap-1">
          {reviews.map((review) => (
            <li
              key={review.id}
              className="flex items-center justify-between gap-2 text-xs"
              data-testid="mercury-skill-review"
              data-status={review.status}
              data-stale={review.stale}
            >
              <span className="min-w-0 truncate">{review.skills.join(', ')}</span>
              <span className="flex shrink-0 items-center gap-1">
                {review.stale ? (
                  <Badge variant="outline">
                    {translate('components.mercury-learning.stale', 'Stale')}
                  </Badge>
                ) : null}
                <Badge variant={review.status === 'pending' ? 'secondary' : 'outline'}>
                  {review.status === 'pending'
                    ? translate('components.mercury-learning.pending', 'Pending')
                    : review.status === 'approved'
                      ? translate('components.mercury-learning.approved', 'Approved')
                      : translate('components.mercury-learning.rejected', 'Rejected')}
                </Badge>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => openReview(review.id)}
                >
                  {translate('components.mercury-learning.review', 'Review')}
                </Button>
                {status.features['skill-history'].available && review.status === 'approved'
                  ? review.skills.map((name) => (
                      <Button
                        key={name}
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => openHistory(name)}
                      >
                        {translate('components.mercury-learning.history', 'History')}
                      </Button>
                    ))
                  : null}
              </span>
            </li>
          ))}
        </ul>
      )}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      <ReviewDialog
        review={open}
        busy={busy}
        canEdit={status.features['skill-transfer'].available}
        close={() => setOpen(null)}
        decide={(approve) =>
          open &&
          act(async () => {
            await call('mercuryLearning.skillDecide', {
              target,
              proposalId: open.id,
              expectedRevision: open.revision,
              approve
            })
            setOpen(null)
          })
        }
        replace={(path, content) =>
          open &&
          act(async () => {
            await call('mercuryLearning.skillEdit', {
              target,
              proposalId: open.id,
              files: [{ action: 'put', path, content }]
            })
            setOpen(null)
          })
        }
      />
      <HistoryDialog
        history={history}
        busy={busy}
        destinations={status.features['skill-transfer'].available ? destinations : []}
        close={() => setHistory(null)}
        restore={(revision) =>
          history &&
          act(async () => {
            await call('mercuryLearning.skillRestore', { target, name: history.name, revision })
            setHistory(null)
          })
        }
        share={(destination) =>
          history &&
          act(async () => {
            await call('mercuryLearning.skillShare', {
              source: target,
              destination,
              name: history.name,
              revision: history.current
            })
            setHistory(null)
          })
        }
      />
    </section>
  )
}

function ReviewDialog({
  review,
  busy,
  canEdit,
  close,
  decide,
  replace
}: {
  review: MercurySkillReview | null
  busy: boolean
  canEdit: boolean
  close: () => void
  decide: (approve: boolean) => void
  replace: (path: string, content: string) => void
}): React.JSX.Element {
  const [editing, setEditing] = useState<{ path: string; content: string } | null>(null)
  const pending = review?.status === 'pending'
  const executable = review?.changes.some((change) => change.files.some((file) => file.executable))
  const requested = review?.changes.flatMap((change) => change.requestedTools) ?? []
  return (
    <Dialog
      open={review !== null}
      onOpenChange={(next) => {
        if (!next) {
          setEditing(null)
          close()
        }
      }}
    >
      <DialogContent surface="security" scrollable className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            {translate('components.mercury-learning.reviewTitle', 'Review {{skills}}', {
              skills: review?.skills.join(', ') ?? ''
            })}
          </DialogTitle>
          <DialogDescription>
            {review?.sharedFrom
              ? translate(
                  'components.mercury-learning.sharedFrom',
                  'Shared in by you from another profile at its revision {{revision}} ({{digest}}). Approving here activates it in this profile only.',
                  {
                    revision: review.sharedFrom.sourceRevision,
                    digest: review.sharedFrom.digest.slice(0, 19)
                  }
                )
              : translate(
                  'components.mercury-learning.reviewBody',
                  'Proposed in Mercury. Approving activates exactly this revision; chats already running keep the one they started with.'
                )}
          </DialogDescription>
        </DialogHeader>
        {review ? (
          <p className="text-xs text-muted-foreground" data-testid="mercury-skill-provenance">
            {reviewProvenance(review)}
          </p>
        ) : null}
        {review?.stale ? (
          <p role="alert" className="text-xs text-destructive">
            {translate(
              'components.mercury-learning.staleBody',
              'The skill changed since this was proposed, so it can’t be approved. Reject it, or approve its replacement.'
            )}
          </p>
        ) : null}
        <div className="flex flex-col gap-1 text-xs" data-testid="mercury-skill-access">
          <span className="font-medium">
            {translate('components.mercury-learning.access', 'Tool access')}
          </span>
          <span className="text-muted-foreground">
            {requested.length > 0
              ? translate(
                  'components.mercury-learning.accessRequested',
                  'SKILL.md asks for {{tools}}. Approving grants none of it, and Mercury refuses to share a skill that asks.',
                  { tools: requested.join('; ') }
                )
              : translate(
                  'components.mercury-learning.accessNone',
                  'Asks for no tool access. It runs only with the tools a chat already has.'
                )}
          </span>
          {executable ? (
            <span className="text-muted-foreground">
              {translate(
                'components.mercury-learning.executable',
                'Some files aren’t plain text. They never run from a review and can’t be shared to another profile.'
              )}
            </span>
          ) : null}
        </div>
        {review?.changes.map((change) => (
          <div key={change.name} className="flex flex-col gap-2" data-testid="mercury-skill-change">
            <span className="text-xs text-muted-foreground">
              {change.baseRevision === null
                ? translate('components.mercury-learning.newSkill', 'New skill {{name}}', {
                    name: change.name
                  })
                : translate(
                    'components.mercury-learning.changedSkill',
                    '{{name}}: revision {{base}} now, proposed as the next',
                    { name: change.name, base: change.baseRevision }
                  )}
            </span>
            {change.files.map((file) => (
              <div key={file.path} className="flex flex-col gap-1">
                <span className="font-mono text-xs">
                  {file.path}
                  {file.executable
                    ? ` · ${translate('components.mercury-learning.notText', 'not plain text')}`
                    : ''}
                </span>
                {editing?.path === file.path ? (
                  <Textarea
                    className="min-h-40 font-mono text-xs"
                    aria-label={`Edit ${file.path}`}
                    value={editing.content}
                    onChange={(event) =>
                      setEditing({ path: file.path, content: event.target.value })
                    }
                  />
                ) : (
                  <div className="grid gap-2 sm:grid-cols-2">
                    <pre className="scrollbar-sleek max-h-48 overflow-auto rounded-md border border-border p-2 font-mono text-xs whitespace-pre-wrap">
                      {file.before ?? translate('components.mercury-learning.absent', '(none)')}
                    </pre>
                    <pre className="scrollbar-sleek max-h-48 overflow-auto rounded-md border border-border p-2 font-mono text-xs whitespace-pre-wrap">
                      {file.after ?? translate('components.mercury-learning.removed', '(removed)')}
                    </pre>
                  </div>
                )}
                {pending && canEdit && file.after !== null && !file.executable ? (
                  editing?.path === file.path ? (
                    <span className="flex gap-1">
                      <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
                        {translate('components.mercury-learning.cancel', 'Cancel')}
                      </Button>
                      <Button
                        size="sm"
                        disabled={busy}
                        onClick={() => {
                          replace(file.path, editing.content)
                          setEditing(null)
                        }}
                      >
                        {translate(
                          'components.mercury-learning.proposeReplacement',
                          'Propose as replacement'
                        )}
                      </Button>
                    </span>
                  ) : (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="self-start"
                      disabled={busy}
                      onClick={() => setEditing({ path: file.path, content: file.after ?? '' })}
                    >
                      {translate('components.mercury-learning.edit', 'Edit')}
                    </Button>
                  )
                ) : null}
              </div>
            ))}
          </div>
        ))}
        <DialogFooter>
          <Button variant="ghost" onClick={close}>
            {translate('components.mercury-learning.close', 'Close')}
          </Button>
          {pending ? (
            <>
              <Button variant="outline" disabled={busy} onClick={() => decide(false)}>
                {translate('components.mercury-learning.reject', 'Reject')}
              </Button>
              <Button disabled={busy || review?.stale === true} onClick={() => decide(true)}>
                {translate('components.mercury-learning.approve', 'Approve this revision')}
              </Button>
            </>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function HistoryDialog({
  history,
  busy,
  destinations,
  close,
  restore,
  share
}: {
  history: MercurySkillHistory | null
  busy: boolean
  destinations: MercuryShareDestination[]
  close: () => void
  restore: (revision: number) => void
  share: (destination: MercuryProfileTarget) => void
}): React.JSX.Element {
  const [destination, setDestination] = useState<string>('')
  const chosen = destinations.find((entry) => destinationValue(entry.target) === destination)
  return (
    <Dialog open={history !== null} onOpenChange={(next) => (next ? undefined : close())}>
      <DialogContent surface="security" scrollable>
        <DialogHeader>
          <DialogTitle>
            {translate('components.mercury-learning.historyTitle', '{{name}} history', {
              name: history?.name ?? ''
            })}
          </DialogTitle>
          <DialogDescription>
            {translate(
              'components.mercury-learning.historyBody',
              'Restoring proposes the earlier revision as a new review; nothing changes until you approve it.'
            )}
          </DialogDescription>
        </DialogHeader>
        <ul className="flex flex-col gap-1 text-xs" data-testid="mercury-skill-history">
          {history?.revisions.map((entry) => (
            <li key={entry.revision} className="flex items-center justify-between gap-2">
              <span>
                {translate(
                  'components.mercury-learning.revisionLine',
                  'Revision {{revision}} · {{action}} · {{origin}}',
                  { revision: entry.revision, action: entry.action, origin: entry.origin }
                )}
              </span>
              {entry.revision === history.current ? (
                <Badge variant="secondary">
                  {translate('components.mercury-learning.current', 'Current')}
                </Badge>
              ) : (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => restore(entry.revision)}
                >
                  {translate('components.mercury-learning.restore', 'Restore')}
                </Button>
              )}
            </li>
          ))}
        </ul>
        {destinations.length > 0 ? (
          <div className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">
              {translate(
                'components.mercury-learning.shareBody',
                'Share revision {{revision}} into another profile. Only its text files go; no chats, keys or tool access. It arrives there as a review you approve separately.',
                { revision: history?.current ?? 0 }
              )}
            </span>
            <div className="flex items-center gap-2">
              <Select value={destination} onValueChange={setDestination}>
                <SelectTrigger size="sm" className="w-48" aria-label="Share into">
                  <SelectValue
                    placeholder={translate(
                      'components.mercury-learning.shareTo',
                      'Choose a profile'
                    )}
                  />
                </SelectTrigger>
                <SelectContent>
                  {destinations.map((entry) => (
                    <SelectItem
                      key={destinationValue(entry.target)}
                      value={destinationValue(entry.target)}
                    >
                      {entry.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button
                size="sm"
                variant="outline"
                disabled={busy || chosen === undefined}
                onClick={() => chosen && share(chosen.target)}
              >
                {translate('components.mercury-learning.share', 'Share for review')}
              </Button>
            </div>
          </div>
        ) : null}
        <DialogFooter>
          <Button variant="ghost" onClick={close}>
            {translate('components.mercury-learning.close', 'Close')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
