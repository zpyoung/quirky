import { ArrowDown, ArrowUp, CircleHelp, Minus, type LucideIcon } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import type { AdaptiveTrendPoint } from '../../../../shared/fork-loops/adaptive-loop-view'
import type { LoopObjective } from '../../../../shared/fork-loops/adaptive-objective'
import { SECTION_HEADING } from '../loop-rail-parts'
import { progressLabel } from './adaptive-status-labels'
import { trendChanges, type TrendChange } from './adaptive-trend-change'

const SHOWN_POINTS = 8

const GLYPH: Record<TrendChange, LucideIcon> = {
  first: Minus,
  progress: ArrowUp,
  'no-material-change': Minus,
  regression: ArrowDown,
  'in-bounds': Minus,
  'out-of-bounds': ArrowDown,
  unknown: CircleHelp
}

function changeLabel(change: TrendChange): string {
  switch (change) {
    case 'first':
      return translate('fork.loops.adaptive.trend.first', 'First reading')
    case 'in-bounds':
      return translate('fork.loops.adaptive.trend.inBounds', 'Healthy')
    case 'out-of-bounds':
      return translate('fork.loops.adaptive.trend.outOfBounds', 'Drifted')
    case 'progress':
    case 'no-material-change':
    case 'regression':
    case 'unknown':
      return progressLabel(change)
  }
}

/** The last readings as words beside a glyph, so none of them depends on color. */
export function AdaptiveTrend({
  points,
  objective
}: {
  points: readonly AdaptiveTrendPoint[]
  objective: Exclude<LoopObjective, { kind: 'complete' }>
}): React.JSX.Element | null {
  if (points.length === 0) {
    return null
  }
  const changes = trendChanges(points, objective)
  const rows = points
    .map((point, index) => ({ point, change: changes[index] ?? 'unknown' }))
    .slice(-SHOWN_POINTS)
    .toReversed()
  const title = translate('fork.loops.adaptive.trend.title', 'Readings')
  return (
    <section aria-label={title} className="space-y-1">
      <h3 className={SECTION_HEADING}>{title}</h3>
      <ul className="space-y-0.5">
        {rows.map(({ point, change }) => {
          const Glyph = GLYPH[change]
          return (
            <li
              key={`${point.iteration?.n}:${point.iteration?.attempt}:${point.at}`}
              className="flex items-center gap-2 text-xs"
            >
              <span className="w-7 shrink-0 text-muted-foreground">
                {point.iteration ? `#${point.iteration.n}` : ''}
              </span>
              <Glyph aria-hidden className="size-3 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">{changeLabel(change)}</span>
              <span className="shrink-0 font-mono tabular-nums">
                {point.value === null
                  ? translate('fork.loops.adaptive.measure.none', 'No reading')
                  : `${point.value} ${objective.metric.unit}`}
              </span>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
