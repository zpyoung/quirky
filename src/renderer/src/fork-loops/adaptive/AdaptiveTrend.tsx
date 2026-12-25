import { ArrowDown, ArrowUp, CircleHelp, Minus, type LucideIcon } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import type {
  AdaptiveTrendPoint,
  AdaptiveTrendVerdict
} from '../../../../shared/fork-loops/adaptive-loop-view'
import { SECTION_HEADING } from '../loop-rail-parts'
import { progressLabel } from './adaptive-status-labels'

const SHOWN_POINTS = 8

const GLYPH: Record<AdaptiveTrendVerdict, LucideIcon> = {
  first: Minus,
  progress: ArrowUp,
  'no-material-change': Minus,
  regression: ArrowDown,
  'in-bounds': Minus,
  'out-of-bounds': ArrowDown,
  unknown: CircleHelp
}

function verdictLabel(verdict: AdaptiveTrendVerdict): string {
  switch (verdict) {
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
      return progressLabel(verdict)
  }
}

/** The last readings as words beside a glyph, so none of them depends on color. */
export function AdaptiveTrend({
  points,
  unit
}: {
  points: readonly AdaptiveTrendPoint[]
  unit: string
}): React.JSX.Element | null {
  if (points.length === 0) {
    return null
  }
  const rows = points.slice(-SHOWN_POINTS).toReversed()
  const title = translate('fork.loops.adaptive.trend.title', 'Readings')
  return (
    <section aria-label={title} className="space-y-1">
      <h3 className={SECTION_HEADING}>{title}</h3>
      <ul className="space-y-0.5">
        {rows.map((point) => {
          const Glyph = GLYPH[point.verdict]
          return (
            <li
              key={`${point.iteration?.n}:${point.iteration?.attempt}:${point.at}`}
              className="flex items-center gap-2 text-xs"
            >
              <span className="w-7 shrink-0 text-muted-foreground">
                {point.iteration ? `#${point.iteration.n}` : ''}
              </span>
              <Glyph aria-hidden className="size-3 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">{verdictLabel(point.verdict)}</span>
              <span className="shrink-0 font-mono tabular-nums">
                {point.value === null
                  ? translate('fork.loops.adaptive.measure.none', 'No reading')
                  : `${point.value} ${unit}`}
              </span>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
