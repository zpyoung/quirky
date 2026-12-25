import { useId } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import type { AdaptiveLoopConfig } from '../../../../shared/fork-loops/adaptive-objective'
import type {
  LoopCheckpointView,
  LoopComparedResult,
  LoopResultComparison
} from '../../../../shared/fork-loops/loop-checkpoint'
import {
  dominatedText,
  measuredName,
  measureText,
  preferredText,
  reasonText,
  resultName,
  resultNames,
  spendingText
} from './loop-result-text'

function iterationText(view: LoopCheckpointView): string {
  return view.reference.attempt === null
    ? translate('fork.loops.adaptive.results.beforeStart', 'Before the first iteration')
    : translate('fork.loops.adaptive.results.afterIteration', 'After iteration {{n}}', {
        n: view.reference.attempt.n
      })
}

/** Null while everything can be restored. */
function filesText({ state }: LoopCheckpointView['recovery']): string | null {
  switch (state) {
    case 'full':
      return null
    case 'partial':
      return translate(
        'fork.loops.adaptive.results.filesPartial',
        'Not every file was saved with this result.'
      )
    case 'none':
      return translate('fork.loops.adaptive.results.filesNone', "Its files can't be restored.")
  }
}

export type LoopResultActions = {
  busy: boolean
  /** Why nothing can be restored now; null when it can. */
  restoreBlocked: string | null
  onChoose: (checkpoint: number | null) => void
  onPreview: (checkpoint: number) => void
}

export function ClearChoiceButton({
  busy,
  onChoose
}: Pick<LoopResultActions, 'busy' | 'onChoose'>): React.JSX.Element {
  return (
    <Button
      type="button"
      variant="outline"
      size="xs"
      disabled={busy}
      onClick={() => onChoose(null)}
    >
      {translate('fork.loops.adaptive.results.clear', 'Clear choice')}
    </Button>
  )
}

/** One measured result: what it scored, why it is or isn't preferred, and what to do with it. */
export function LoopResultRow({
  result,
  view,
  comparison,
  adaptive,
  actions
}: {
  result: LoopComparedResult
  view: LoopCheckpointView | undefined
  comparison: LoopResultComparison
  adaptive: AdaptiveLoopConfig
  actions: LoopResultActions
}): React.JSX.Element {
  const { checkpoint, dominatedBy, measures, reasons, replaces, selectable, uncertainAgainst } =
    result
  const { baseline, current, metrics, selection } = comparison
  const { busy, restoreBlocked, onChoose, onPreview } = actions
  const blockedId = useId()
  const preferred =
    selection.kind === 'selected' && selection.checkpoint === checkpoint ? selection.reason : null
  const isChosen = preferred === 'user_choice'
  const files = view ? filesText(view.recovery) : null
  const notes = [
    ...(preferred === null ? [] : [preferredText(preferred)]),
    ...(isChosen
      ? [
          translate(
            'fork.loops.adaptive.results.chosenNote',
            'Its files are kept. Nothing in the workspace changed.'
          )
        ]
      : []),
    ...dominatedBy.map((better) =>
      dominatedText(
        better.checkpoint,
        better.better.map((id) => measuredName(adaptive, id)).join(', ')
      )
    ),
    ...reasons
      .filter((reason) => reason.code !== 'dominated_by')
      .map((reason) => reasonText(reason, adaptive)),
    ...(uncertainAgainst.length === 0
      ? []
      : [
          translate(
            'fork.loops.adaptive.results.overlaps',
            'Too close to tell apart from {{checkpoints}}',
            { checkpoints: resultNames(uncertainAgainst) }
          )
        ]),
    ...(replaces.length === 0
      ? []
      : [
          translate(
            'fork.loops.adaptive.results.replaces',
            'Measured again. Replaces {{checkpoints}}.',
            { checkpoints: resultNames(replaces) }
          )
        ]),
    ...(files === null ? [] : [files])
  ]
  return (
    <li
      aria-label={resultName(checkpoint)}
      className="space-y-2 rounded-md border border-border p-2 text-xs"
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="font-medium">{resultName(checkpoint)}</span>
        {preferred === null ? null : (
          <Badge variant="default">
            {translate('fork.loops.adaptive.results.preferred', 'Preferred')}
          </Badge>
        )}
        {baseline === checkpoint ? (
          <Badge variant="outline">
            {translate('fork.loops.adaptive.results.baseline', 'Baseline')}
          </Badge>
        ) : null}
        {current === checkpoint ? (
          <Badge variant="outline">
            {translate('fork.loops.adaptive.results.current', 'Current')}
          </Badge>
        ) : null}
      </div>
      {view ? <p className="text-muted-foreground">{iterationText(view)}</p> : null}
      <dl className="space-y-1">
        {metrics.map(({ id, unit }) => {
          const measure = measures[id]
          return measure ? (
            <div key={id} className="flex items-baseline justify-between gap-3">
              <dt className="min-w-0 break-words text-muted-foreground">
                {measuredName(adaptive, id)}
              </dt>
              <dd className="text-right tabular-nums">{measureText(measure, unit)}</dd>
            </div>
          ) : null
        })}
      </dl>
      <p className="text-muted-foreground">{spendingText(view, result.spendingIsKnown)}</p>
      {notes.length === 0 ? null : (
        <ul className="space-y-0.5">
          {notes.map((note) => (
            <li key={note} className="break-words text-muted-foreground">
              {note}
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {isChosen ? (
          <ClearChoiceButton {...actions} />
        ) : selectable ? (
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={busy}
            onClick={() => onChoose(checkpoint)}
          >
            {translate('fork.loops.adaptive.results.choose', 'Choose')}
          </Button>
        ) : null}
        {view && view.recovery.state !== 'none' ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={busy || restoreBlocked !== null}
            aria-describedby={restoreBlocked === null ? undefined : blockedId}
            onClick={() => onPreview(checkpoint)}
          >
            {translate('fork.loops.adaptive.results.preview', 'Preview restore')}
          </Button>
        ) : null}
        {restoreBlocked === null || !view || view.recovery.state === 'none' ? null : (
          <span id={blockedId} className="text-muted-foreground">
            {restoreBlocked}
          </span>
        )}
      </div>
    </li>
  )
}
