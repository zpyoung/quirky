import { useEffect, useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import type {
  BehaviorChange,
  BehaviorPassage,
  BehaviorPlace
} from '../../../../shared/behavior-review/behavior-review'
import { behaviorSideText } from '../../../../shared/behavior-review/behavior-review-text'
import { cn } from '@/lib/utils'
import { groupByCapability } from './behavior-capability-groups'
import { behaviorPlaceWords, behaviorWords } from './behavior-review-words'
import { BehaviorSourceExcerpt, type BehaviorSourceReader } from './BehaviorSourceExcerpt'

const CHANGES_BEFORE_SHOW_ALL = 10

/** What the surface around a list of changes can do with them. */
export type BehaviorChangeActions = {
  /** Shows the code a change is in; absent where there is none to show. */
  onShowChange?: (change: BehaviorChange) => void
  onOpenTest?: (test: BehaviorPlace) => void
  /** Whether the code of a change was taken back since. */
  isReverted?: (change: BehaviorChange) => boolean
  /** The change shown last. */
  shownId?: string | null
  /** Lines to show below the change shown last, when no diff on screen holds them. */
  excerpt?: { passage: BehaviorPassage; read: BehaviorSourceReader } | null
}

export function showChangeLabel(change: BehaviorChange): string {
  return translate(
    'components.behaviorReview.list.showNamed',
    'Show change: {{change}}, {{place}}',
    { change: behaviorWords().kinds[change.kind], place: behaviorPlaceWords(change.capability) }
  )
}

function Fact({ name, children }: { name: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <>
      <dt className="text-muted-foreground">{name}</dt>
      <dd className="min-w-0 [overflow-wrap:anywhere]">{children}</dd>
    </>
  )
}

function ChangeRow({
  change,
  onShowChange,
  onOpenTest,
  isReverted,
  shownId,
  excerpt,
  inGroup
}: BehaviorChangeActions & { change: BehaviorChange; inGroup: boolean }): React.JSX.Element {
  const words = behaviorWords()
  const titleId = useId()
  const shown = shownId === change.id
  const row = useRef<HTMLLIElement>(null)
  useEffect(() => {
    if (shown && inGroup) {
      row.current?.scrollIntoView?.({ block: 'nearest' })
    }
  }, [inGroup, shown])
  const { triggers, risks, unknowns, tests } = change
  const before = behaviorSideText(change, 'before', words)
  const after = behaviorSideText(change, 'after', words)
  const unclear = new Set(
    unknowns.map(({ reason, name }) =>
      name ? `${words.unknowns[reason]} (${name})` : words.unknowns[reason]
    )
  )
  return (
    <li
      ref={row}
      aria-labelledby={titleId}
      aria-current={shown ? 'true' : undefined}
      className={cn(
        'flex min-w-0 flex-col gap-1 py-2',
        inGroup && 'px-3',
        inGroup && shown && 'bg-accent'
      )}
    >
      <div className="flex min-w-0 items-start gap-2">
        <div className="min-w-0 flex-1">
          <p id={titleId} className="font-medium">
            {words.kinds[change.kind]}
          </p>
          {!inGroup && (
            <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
              {behaviorPlaceWords(change.capability)}
            </p>
          )}
          {change.materiality === 'high' && (
            <p className="text-xs text-muted-foreground">
              {translate('components.behaviorReview.list.high', 'Likely to matter most')}
            </p>
          )}
          {isReverted?.(change) && (
            <p className="text-xs text-muted-foreground">
              {translate(
                'components.behaviorReview.list.reverted',
                'Reverted after this change was made'
              )}
            </p>
          )}
        </div>
        {onShowChange && (
          <Button
            type="button"
            variant="outline"
            size="xs"
            aria-label={showChangeLabel(change)}
            onClick={() => onShowChange(change)}
          >
            {translate('components.behaviorReview.list.showChange', 'Show change')}
          </Button>
        )}
      </div>
      <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
        {before && (
          <Fact name={translate('components.behaviorReview.list.before', 'Before')}>{before}</Fact>
        )}
        {after && (
          <Fact name={translate('components.behaviorReview.list.after', 'After')}>{after}</Fact>
        )}
        {triggers.length > 0 && (
          <Fact name={translate('components.behaviorReview.list.startedBy', 'Started by')}>
            {triggers.map(behaviorPlaceWords).join(', ')}
          </Fact>
        )}
        {risks.length > 0 && (
          <Fact name={translate('components.behaviorReview.list.couldFollow', 'Could follow')}>
            {risks.map(({ claim }) => words.risks[claim]).join('. ')}
          </Fact>
        )}
        {unclear.size > 0 && (
          <Fact name={translate('components.behaviorReview.list.unclear', 'Unclear')}>
            {[...unclear].join('. ')}
          </Fact>
        )}
        {tests.length > 0 && (
          <Fact name={translate('components.behaviorReview.list.tests', 'Tests')}>
            <ul className="flex flex-col items-start">
              {tests.map((test) => (
                <li key={`${test.path}\0${test.symbol}`} className="max-w-full">
                  {onOpenTest ? (
                    <Button
                      type="button"
                      variant="link"
                      size="xs"
                      className="h-auto max-w-full whitespace-normal p-0 text-left [overflow-wrap:anywhere]"
                      aria-label={translate(
                        'components.behaviorReview.list.openTest',
                        'Open test {{path}}',
                        { path: test.path }
                      )}
                      onClick={() => onOpenTest(test)}
                    >
                      {behaviorPlaceWords(test)}
                    </Button>
                  ) : (
                    behaviorPlaceWords(test)
                  )}
                </li>
              ))}
            </ul>
            <p className="text-muted-foreground">
              {translate(
                'components.behaviorReview.list.testsNote',
                'These tests call this code. This review didn’t run them.'
              )}
            </p>
          </Fact>
        )}
      </dl>
      {shown && excerpt && <BehaviorSourceExcerpt {...excerpt} />}
    </li>
  )
}

/**
 * Behavioral changes, the most consequential first. It knows nothing about where the two versions
 * come from, so a turn, a branch and a review can all show their changes with it.
 */
export function BehaviorChangeList({
  changes,
  grouped = false,
  ...actions
}: BehaviorChangeActions & {
  changes: readonly BehaviorChange[]
  /** Puts the changes to one capability together, below its name. */
  grouped?: boolean
}): React.JSX.Element {
  const [showAll, setShowAll] = useState(false)
  const title = translate('components.behaviorReview.list.title', 'Behavioral changes')
  const ordered = grouped ? groupByCapability(changes).flatMap((group) => group.changes) : changes
  const current = ordered.findIndex(({ id }) => id === actions.shownId)
  const all = showAll || (grouped && current >= CHANGES_BEFORE_SHOW_ALL)
  const shown = all ? ordered : ordered.slice(0, CHANGES_BEFORE_SHOW_ALL)
  const rows = (among: readonly BehaviorChange[]) =>
    among.map((change) => (
      <ChangeRow key={change.id} change={change} inGroup={grouped} {...actions} />
    ))
  return (
    <>
      {grouped ? (
        <ul aria-label={title} className="flex min-w-0 flex-col">
          {groupByCapability(shown).map(({ capability, changes: together }) => {
            const place = behaviorPlaceWords(capability)
            return (
              <li key={place} className="border-b border-border">
                <h4 className="px-3 pt-2 text-xs text-muted-foreground [overflow-wrap:anywhere]">
                  {place}
                </h4>
                <ol aria-label={place} className="flex min-w-0 flex-col divide-y divide-border">
                  {rows(together)}
                </ol>
              </li>
            )
          })}
        </ul>
      ) : (
        <ol aria-label={title} className="flex min-w-0 flex-col divide-y divide-border">
          {rows(shown)}
        </ol>
      )}
      {shown.length < changes.length && (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="self-start"
          onClick={() => setShowAll(true)}
        >
          {translate('components.behaviorReview.list.showAll', 'Show all {{count}}', {
            count: changes.length
          })}
        </Button>
      )}
    </>
  )
}
