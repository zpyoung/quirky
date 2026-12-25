import { useCallback } from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react'
import type { CitedPassages } from '@/components/chat/cards/cited-patch-lines'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import { readReviewSource, type ShownReview } from '@/runtime/review-behavior-client'
import type { BehaviorPassage } from '../../../../shared/behavior-review/behavior-review'
import { groupByCapability } from './behavior-capability-groups'
import type { ShownFile } from './behavior-passages'
import { behaviorCountWords, BehaviorReviewPanel } from './BehaviorReviewPanel'
import type { BehaviorSourceReader } from './BehaviorSourceExcerpt'
import type { KeptComparison } from './review-behavior-memory'
import { ShownPassageAnnouncement } from './ShownPassageAnnouncement'
import type { ReviewBehavior } from './use-review-behavior'
import { useShownBehaviorChange } from './use-shown-behavior-change'

const NO_FILES: readonly ShownFile[] = []
const NOWHERE = (): void => {}

/** Shows the lines on their own, for code that the diff on screen doesn't hold. */
function excerptOf(
  shown: ReturnType<typeof useShownBehaviorChange>['shown'],
  read: BehaviorSourceReader
) {
  return shown && !shown.inDiff ? { passage: shown.passage, read } : null
}

function useReviewSource({ target, versions }: ShownReview): BehaviorSourceReader {
  return useCallback(
    (passage) => readReviewSource({ target, versions }, passage),
    [target, versions]
  )
}

function StepButton({
  label,
  onClick,
  children
}: {
  label: string
  onClick: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button type="button" variant="ghost" size="icon-xs" aria-label={label} onClick={onClick}>
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

function shortVersion({ commit, tree }: { commit: string | null; tree: string }): string {
  return (commit ?? tree).slice(0, 7)
}

/** The comparison from before the review changed, with its own source and nothing in the diff. */
function EarlierComparison({ earlier }: { earlier: KeptComparison }): React.JSX.Element {
  const { shown, showChange } = useShownBehaviorChange({ files: NO_FILES, onShowInDiff: NOWHERE })
  const readSource = useReviewSource(earlier.review)
  const { pinned } = earlier.state
  return (
    <section
      aria-label={translate('components.behaviorReview.review.earlier', 'Earlier comparison')}
      className="flex min-w-0 flex-col gap-1 border-t border-border px-3 py-2"
    >
      <p className="text-xs font-medium">
        {translate('components.behaviorReview.review.earlier', 'Earlier comparison')}
      </p>
      <p className="text-xs text-muted-foreground">
        {pinned
          ? translate(
              'components.behaviorReview.review.outdated',
              'Out of date. It compared {{base}} with {{head}}, which this review no longer shows.',
              { base: shortVersion(pinned.base), head: shortVersion(pinned.head) }
            )
          : null}
      </p>
      <BehaviorReviewPanel
        target={earlier.review.target}
        state={earlier.state}
        onCheck={NOWHERE}
        onShowChange={showChange}
        shownId={shown?.id ?? null}
        excerpt={excerptOf(shown, readSource)}
      />
    </section>
  )
}

export type ReviewBehaviorListProps = {
  behavior: ReviewBehavior
  /** The files of the diff on screen that belong to these two versions. */
  files: readonly ShownFile[]
  /** Whether the diff on screen shows the version that a passage is from. */
  holds?: (passage: BehaviorPassage) => boolean
  /** Brings lines on screen in the diff, which must leave focus and selection alone. */
  onShowInDiff: (cited: CitedPassages) => void
  /** Opens the versions the branch has now. */
  onOpenLatest?: () => void
  notes?: readonly string[]
}

function VersionsOnScreen({
  behavior: { review, state, check },
  files,
  holds,
  onShowInDiff,
  onOpenLatest,
  notes
}: ReviewBehaviorListProps): React.JSX.Element {
  const { shown, showChange } = useShownBehaviorChange({
    files,
    onShowInDiff,
    ...(holds ? { holds } : {})
  })
  const readSource = useReviewSource(review)
  const found = state?.state === 'ready' ? state.review : null
  const ordered = found ? groupByCapability(found.changes).flatMap(({ changes }) => changes) : []
  const step = (by: 1 | -1): void => {
    const at = ordered.findIndex(({ id }) => id === shown?.id)
    const from = at === -1 && by === -1 ? 0 : at
    const next = ordered[(from + by + ordered.length) % ordered.length]
    if (next) {
      showChange(next)
    }
  }
  return (
    <div className="flex min-w-0 flex-col gap-1 pb-2">
      {state?.moved && (
        <div className="flex min-w-0 flex-col items-start gap-1 border-b border-border px-3 pb-2">
          <p role="status" className="text-xs">
            {translate(
              'components.behaviorReview.review.moved',
              'The branch has changed since. This is about the versions in this diff.'
            )}
          </p>
          {onOpenLatest && (
            <Button type="button" variant="outline" size="xs" onClick={onOpenLatest}>
              {translate('components.behaviorReview.review.openLatest', 'Open the latest changes')}
            </Button>
          )}
        </div>
      )}
      {found && (
        <div className="flex min-w-0 items-center gap-1 px-3">
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            {behaviorCountWords(found.changes.length + found.omitted)}
          </span>
          {ordered.length > 0 && (
            <>
              <StepButton
                label={translate('components.behaviorReview.review.previous', 'Previous change')}
                onClick={() => step(-1)}
              >
                <ChevronUp className="size-3.5" />
              </StepButton>
              <StepButton
                label={translate('components.behaviorReview.review.next', 'Next change')}
                onClick={() => step(1)}
              >
                <ChevronDown className="size-3.5" />
              </StepButton>
            </>
          )}
        </div>
      )}
      {state === null && (
        <p className="px-3 text-xs text-muted-foreground">
          {translate('components.behaviorReview.review.waiting', 'Waiting for an answer')}
        </p>
      )}
      <BehaviorReviewPanel
        expanded
        target={review.target}
        state={state}
        onCheck={check}
        onShowChange={showChange}
        shownId={shown?.id ?? null}
        excerpt={excerptOf(shown, readSource)}
        {...(notes ? { notes } : {})}
      />
      <ShownPassageAnnouncement passage={shown?.passage} />
    </div>
  )
}

/** How the versions in a diff viewer behave differently, by the code each change affects. */
export function ReviewBehaviorList(props: ReviewBehaviorListProps): React.JSX.Element {
  const { key, earlier } = props.behavior
  return (
    <>
      {/* Other versions start over, so nothing shown for the last ones can stay. */}
      <VersionsOnScreen key={key} {...props} />
      {earlier && <EarlierComparison key={earlier.key} earlier={earlier} />}
    </>
  )
}
