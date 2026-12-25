import { useId, useState } from 'react'
import { ChevronRight, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { getIntlLocale, translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import type {
  BehaviorReview,
  BehaviorReviewState,
  BehaviorReviewUnavailable
} from '../../../../shared/behavior-review/behavior-review'
import {
  BehaviorChangeList,
  showChangeLabel,
  type BehaviorChangeActions
} from './BehaviorChangeList'
import { BehaviorSourceExcerpt } from './BehaviorSourceExcerpt'
import { RequirementGapLines } from './RequirementGapLines'
import { SystemExplorerButton } from './SystemExplorerButton'
import {
  behaviorPlaceWords,
  behaviorUnavailableWords,
  behaviorWords
} from './behavior-review-words'

export function behaviorCountWords(count: number): string {
  return count === 1
    ? translate('components.behaviorReview.panel.countOne', '{{count}} behavioral change', {
        count
      })
    : translate('components.behaviorReview.panel.countMany', '{{count}} behavioral changes', {
        count
      })
}

function timeWords(at: number): string {
  return new Intl.DateTimeFormat(getIntlLocale(), {
    dateStyle: 'medium',
    timeStyle: 'short'
  }).format(at)
}

/** What the comparison left out or can't be sure of, in the order a reader needs it. */
function limitWords({
  basis,
  before,
  after,
  within,
  omitted,
  notCompared,
  partial
}: BehaviorReview): string[] {
  return [
    ...(basis === 'folder-captures'
      ? [
          translate(
            'components.behaviorReview.panel.captures',
            'These are two saved captures, from {{before}} and {{after}}. They can include other edits.',
            { before: timeWords(before.capturedAt), after: timeWords(after.capturedAt) }
          )
        ]
      : []),
    ...(within
      ? [
          translate(
            'components.behaviorReview.panel.within',
            'Only {{folder}} was compared, because the workspace is too large.',
            { folder: within }
          )
        ]
      : []),
    ...(omitted > 0
      ? [
          omitted === 1
            ? translate(
                'components.behaviorReview.panel.omittedOne',
                '{{count}} more change isn’t listed.',
                { count: omitted }
              )
            : translate(
                'components.behaviorReview.panel.omittedMany',
                '{{count}} more changes aren’t listed.',
                { count: omitted }
              )
        ]
      : []),
    ...(notCompared > 0
      ? [
          notCompared === 1
            ? translate(
                'components.behaviorReview.panel.notComparedOne',
                '{{count}} changed file couldn’t be compared.',
                { count: notCompared }
              )
            : translate(
                'components.behaviorReview.panel.notComparedMany',
                '{{count}} changed files couldn’t be compared.',
                { count: notCompared }
              )
        ]
      : partial
        ? [
            translate(
              'components.behaviorReview.panel.partial',
              'Part of the code couldn’t be compared.'
            )
          ]
        : [])
  ]
}

function ReviewBody({
  review,
  notes,
  grouped = false,
  ...actions
}: BehaviorChangeActions & {
  review: BehaviorReview
  notes: readonly string[]
  grouped?: boolean
}): React.JSX.Element {
  const inset = grouped ? 'px-3' : ''
  return (
    <>
      {review.changes.length > 0 ? (
        <BehaviorChangeList changes={review.changes} grouped={grouped} {...actions} />
      ) : (
        <p className={cn('py-1 text-xs text-muted-foreground', inset)}>
          {translate(
            'components.behaviorReview.panel.none',
            'No behavioral changes were found. This doesn’t prove that nothing changed.'
          )}
        </p>
      )}
      {[...limitWords(review), ...notes].map((note) => (
        <p key={note} className={cn('py-0.5 text-xs text-muted-foreground', inset)}>
          {note}
        </p>
      ))}
    </>
  )
}

function Ready({
  review,
  notes,
  ...actions
}: BehaviorChangeActions & {
  review: BehaviorReview
  notes: readonly string[]
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const bodyId = useId()
  const { changes, omitted } = review
  const { onShowChange, isReverted, excerpt } = actions
  const first = changes.find((change) => !isReverted?.(change)) ?? changes[0]
  const total = changes.length + omitted
  return (
    <>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setOpen((shown) => !shown)}
          className="flex min-w-0 items-center gap-2 rounded-md text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronRight
            className={cn(
              'size-3.5 shrink-0 transition-transform motion-reduce:transition-none',
              open && 'rotate-90'
            )}
            aria-hidden="true"
          />
          <span className="font-medium">{behaviorCountWords(total)}</span>
        </button>
        {first && onShowChange && (
          <Button
            type="button"
            variant="outline"
            size="xs"
            className="ml-auto min-w-0 max-w-full shrink"
            aria-label={showChangeLabel(first)}
            onClick={() => onShowChange(first)}
          >
            <span className="truncate">
              {`${behaviorWords().kinds[first.kind]}: ${first.capability.symbol ?? behaviorPlaceWords(first.capability)}`}
            </span>
          </Button>
        )}
      </div>
      {!open && excerpt && <BehaviorSourceExcerpt {...excerpt} />}
      <div id={bodyId} className="flex min-w-0 flex-col empty:hidden">
        {open && <ReviewBody review={review} notes={notes} {...actions} />}
      </div>
    </>
  )
}

/** What can be otherwise by the time the reader looks again: they fixed it, or it passed. */
const WORTH_ANOTHER_CHECK: ReadonlySet<BehaviorReviewUnavailable> = new Set([
  'not-granted',
  'analyzer-outdated',
  'not-fetched',
  'failed'
])

const NO_NOTES: readonly string[] = []

function CheckButton({
  label,
  onCheck
}: {
  label: string
  onCheck: () => void
}): React.JSX.Element {
  return (
    <Button type="button" variant="outline" size="xs" onClick={onCheck}>
      {label}
    </Button>
  )
}

/**
 * How code behaves differently between two versions, collapsed to a line until opened. It draws
 * nothing while the host hasn't answered or has no analyzer, so the review around it stays as it was.
 */
export function BehaviorReviewPanel({
  target,
  state,
  onCheck,
  notes = NO_NOTES,
  className,
  expanded = false,
  ...actions
}: BehaviorChangeActions & {
  /** The host that compared, which also has the paths behind each change. */
  target: RuntimeClientTarget
  state: BehaviorReviewState | null
  onCheck: () => void
  /** What the reader has to know about where these two versions come from. */
  notes?: readonly string[]
  className?: string
  /** Shows the whole list by capability, for a surface that has a heading of its own. */
  expanded?: boolean
}): React.JSX.Element | null {
  const unavailable =
    state?.state === 'unavailable' ? behaviorUnavailableWords(state.reason) : undefined
  if (state === null || unavailable === null) {
    return null
  }
  const inset = expanded ? 'px-3' : ''
  return (
    <section
      aria-label={translate('components.behaviorReview.list.title', 'Behavioral changes')}
      className={cn('flex min-w-0 flex-col gap-1 text-sm', className)}
    >
      {state.state === 'ready' &&
        (expanded ? (
          <ReviewBody review={state.review} notes={notes} grouped {...actions} />
        ) : (
          <Ready review={state.review} notes={notes} {...actions} />
        ))}
      {state.state === 'ready' && state.requirements && (
        <div className={inset}>
          <RequirementGapLines results={state.requirements} />
        </div>
      )}
      {state.state === 'ready' && state.explorer && (
        <div className={inset}>
          <SystemExplorerButton target={target} place={state.explorer} />
        </div>
      )}
      {state.state === 'idle' && (
        <div className={inset}>
          <CheckButton
            label={translate('components.behaviorReview.panel.check', 'Check behavior')}
            onCheck={onCheck}
          />
        </div>
      )}
      {state.state === 'building' && (
        <p className={cn('flex items-center gap-2 text-xs text-muted-foreground', inset)}>
          <Loader2
            className="size-3.5 animate-spin motion-reduce:animate-none"
            aria-hidden="true"
          />
          {state.total > 1
            ? translate(
                'components.behaviorReview.panel.comparingProgress',
                'Comparing behavior, {{done}} of {{total}} files',
                { done: state.done, total: state.total }
              )
            : translate('components.behaviorReview.panel.comparing', 'Comparing behavior')}
        </p>
      )}
      {state.state === 'unavailable' && (
        <div className={cn('flex min-w-0 items-center gap-2 text-xs text-muted-foreground', inset)}>
          <span className="min-w-0">{unavailable}</span>
          {WORTH_ANOTHER_CHECK.has(state.reason) && (
            <CheckButton
              label={translate('components.behaviorReview.panel.checkAgain', 'Check again')}
              onCheck={onCheck}
            />
          )}
        </div>
      )}
    </section>
  )
}
