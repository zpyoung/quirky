import { useMemo, useState } from 'react'
import { ViewCard } from '@/components/chat/panels/view-render/ViewCard'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { getIntlLocale, translate } from '@/i18n/i18n'
import { composeResourceView } from '../../../../packages/plugin-sdk/resource-view-composition'
import { decideResourceView } from '../../../../shared/plugins/resource-view-client'
import type {
  OpenedResourceView,
  ResourceViewReview
} from '../../../../shared/plugins/resource-view-review'
import {
  describeUnavailableView,
  describeViewDecision,
  describeViewSources,
  describeViewStatus,
  describeViewTrouble,
  resourceViewWords
} from '../../../../shared/plugins/resource-view-wording'
import { resourceViewPort, useResourceView, type ShownResourceView } from './use-resource-views'
import '@/components/chat/panels/panels.css'

/** One agent-authored view, with what it reads and, while it waits, the owner's decision. */
export function ResourceViewPanel({
  framed = true,
  onDecided,
  ...shown
}: ShownResourceView & {
  framed?: boolean
  /** Called with what happened once nothing waits here any more. */
  onDecided?: (outcome: string) => void
}): React.JSX.Element {
  const { answer, refresh } = useResourceView(shown)
  const [outcome, setOutcome] = useState<string | null>(null)
  const [isDeciding, setIsDeciding] = useState(false)

  const decide = async (review: ResourceViewReview, decision: 'save' | 'decline') => {
    setIsDeciding(true)
    const { target, place, viewId } = shown
    const { token } = review
    const settled = await decideResourceView(resourceViewPort(target), place, {
      viewId,
      token,
      decision
    })
    const text = describeViewDecision(settled, translate)
    setIsDeciding(false)
    setOutcome(text)
    refresh()
    if (settled.status === 'saved' || settled.status === 'declined') {
      onDecided?.(text)
    }
  }

  const notice =
    answer === null
      ? translate('components.pluginTab.resourceView.loading', 'Opening the view…')
      : answer.status === 'trouble'
        ? describeViewTrouble(answer, translate)
        : answer.status === 'unavailable'
          ? describeUnavailableView(answer, translate)
          : describeViewStatus(answer, translate)
  return (
    <div className="flex min-w-0 flex-col gap-3" data-resource-view={shown.viewId}>
      <div role="status" className="text-xs text-muted-foreground">
        {outcome ? <p className="text-foreground">{outcome}</p> : null}
        <p className="break-words">{notice}</p>
      </div>
      {answer?.status === 'open' ? (
        <>
          <OpenView view={answer} framed={framed} />
          {answer.review ? (
            <Review
              review={answer.review}
              isDeciding={isDeciding}
              onDecide={(decision) => {
                if (answer.review) {
                  void decide(answer.review, decision)
                }
              }}
            />
          ) : null}
        </>
      ) : null}
    </div>
  )
}

function OpenView({ view, framed }: { view: OpenedResourceView; framed: boolean }) {
  const locale = getIntlLocale()
  const composed = useMemo(
    () =>
      composeResourceView(view, {
        locale,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        words: resourceViewWords(translate)
      }),
    [view, locale]
  )
  const rows = describeViewSources(view, (at) => new Date(at).toLocaleTimeString(locale), translate)
  return (
    <>
      {view.isSample ? (
        <Badge variant="outline">
          {translate('components.pluginTab.resourceView.sample', 'Sample, not real data')}
        </Badge>
      ) : null}
      <ViewCard spec={composed} viewId={view.viewId} workspaceRoot={null} framed={framed} />
      <section className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
        <h4 className="font-medium text-foreground">
          {translate('components.pluginTab.resourceView.sources', 'What it reads')}
        </h4>
        <ul className="flex flex-col gap-2">
          {rows.map(({ id, name, fields, readAt, notice }) => (
            <li key={id} className="min-w-0 break-words">
              <p className="text-foreground">{name}</p>
              <p>{[fields, readAt].filter(Boolean).join(' · ')}</p>
              {notice ? <p className="text-status-warning-foreground">{notice}</p> : null}
            </li>
          ))}
        </ul>
      </section>
    </>
  )
}

function Review({
  review,
  isDeciding,
  onDecide
}: {
  review: ResourceViewReview
  isDeciding: boolean
  onDecide: (decision: 'save' | 'decline') => void
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <p className="text-xs text-muted-foreground">
        {review.canSave
          ? translate(
              'components.pluginTab.resourceView.review.explain',
              'Saving keeps this layout and the names of what it reads for the project. It keeps none of the data and gives no new access.'
            )
          : translate(
              'components.pluginTab.resourceView.review.cannotSave',
              'It can’t be saved while something that it reads isn’t permitted.'
            )}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={isDeciding || !review.canSave} onClick={() => onDecide('save')}>
          {translate('components.pluginTab.resourceView.review.save', 'Save view')}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={isDeciding}
          onClick={() => onDecide('decline')}
        >
          {translate('components.pluginTab.resourceView.review.decline', 'Decline')}
        </Button>
      </div>
    </div>
  )
}
