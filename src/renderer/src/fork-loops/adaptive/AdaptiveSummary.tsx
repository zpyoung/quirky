import { Check, CircleHelp, Clock, X, type LucideIcon } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import type {
  AdaptiveCheckResult,
  AdaptiveCheckView,
  AdaptiveLoopView,
  AdaptiveMeasureView
} from '../../../../shared/fork-loops/adaptive-loop-view'
import type { ObjectiveReading } from '../../../../shared/fork-loops/adaptive-observation'
import { SECTION_HEADING } from '../loop-rail-parts'
import { boundsText, goalText } from './adaptive-goal-text'
import { checkResultLabel, nextStepText, progressLabel } from './adaptive-status-labels'

const CHECK_GLYPH: Record<AdaptiveCheckResult, { icon: LucideIcon; tone: string }> = {
  pass: { icon: Check, tone: 'text-status-success' },
  fail: { icon: X, tone: 'text-destructive' },
  unknown: { icon: CircleHelp, tone: 'text-status-warning-foreground' },
  unclaimed: { icon: Clock, tone: 'text-muted-foreground' }
}

function Reading({
  label,
  reading,
  confirmReadings
}: {
  label: string
  reading: ObjectiveReading | null
  confirmReadings: number
}): React.JSX.Element {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="space-y-0.5 text-xs">
        {reading ? (
          <>
            <p className="truncate font-mono tabular-nums">{`${reading.value} ${reading.unit}`}</p>
            <p className="text-2xs text-muted-foreground">
              {reading.readings >= confirmReadings
                ? translate('fork.loops.adaptive.measure.confirmed', 'Confirmed')
                : translate('fork.loops.adaptive.measure.notConfirmed', 'Not confirmed')}
            </p>
          </>
        ) : (
          <p className="text-muted-foreground">
            {translate('fork.loops.adaptive.measure.none', 'No reading')}
          </p>
        )}
      </dd>
    </div>
  )
}

function Measure({
  measure,
  confirmReadings
}: {
  measure: AdaptiveMeasureView
  confirmReadings: number
}): React.JSX.Element {
  const { unit, target, healthy, direction, label } = measure
  return (
    <div className="space-y-2">
      <p className="text-xs break-words text-muted-foreground">
        {[
          ...(label === null ? [] : [label]),
          ...(target === null
            ? []
            : [
                translate('fork.loops.adaptive.measure.target', 'Target {{target}} {{unit}}', {
                  target,
                  unit
                })
              ]),
          ...(healthy === null
            ? []
            : [
                translate('fork.loops.adaptive.measure.healthy', 'Healthy is {{bounds}}', {
                  bounds: boundsText(healthy, unit)
                })
              ]),
          ...(direction === null
            ? []
            : [
                direction === 'increase'
                  ? translate('fork.loops.adaptive.measure.higher', 'Higher is better')
                  : translate('fork.loops.adaptive.measure.lower', 'Lower is better')
              ])
        ].join(' · ')}
      </p>
      <dl className="grid grid-cols-3 gap-2">
        <Reading
          label={translate('fork.loops.adaptive.measure.baseline', 'Baseline')}
          reading={measure.baseline}
          confirmReadings={confirmReadings}
        />
        <Reading
          label={translate('fork.loops.adaptive.measure.now', 'Now')}
          reading={measure.current}
          confirmReadings={confirmReadings}
        />
        <Reading
          label={translate('fork.loops.adaptive.measure.best', 'Best')}
          reading={measure.best}
          confirmReadings={confirmReadings}
        />
      </dl>
    </div>
  )
}

function CheckRow({ check }: { check: AdaptiveCheckView }): React.JSX.Element {
  const { icon: Glyph, tone } = CHECK_GLYPH[check.result]
  return (
    <li className="flex items-start gap-2 text-xs">
      <Glyph aria-hidden className={cn('mt-0.5 size-3 shrink-0', tone)} />
      <span className="min-w-0 flex-1 break-words">
        {check.label}
        {check.kind === 'constraint' ? (
          <span className="text-muted-foreground">
            {' · '}
            {translate('fork.loops.adaptive.summary.constraint', 'constraint')}
          </span>
        ) : check.required ? null : (
          <span className="text-muted-foreground">
            {' · '}
            {translate('fork.loops.adaptive.summary.optional', 'optional')}
          </span>
        )}
      </span>
      <span className="max-w-1/2 shrink-0 text-right text-muted-foreground">
        {checkResultLabel(check.result)}
      </span>
    </li>
  )
}

/** The goal, what was measured for it, and what is still unknown. */
export function AdaptiveSummary({
  view,
  confirmReadings
}: {
  view: AdaptiveLoopView
  confirmReadings: number
}): React.JSX.Element {
  const { label, hint } = goalText(view.kind)
  const title = translate('fork.loops.adaptive.goal.title', 'Goal')
  return (
    <section aria-label={title} className="space-y-2">
      <div className="space-y-0.5">
        <h3 className={SECTION_HEADING}>{title}</h3>
        <p className="text-xs">
          <span className="font-medium">{label}</span>
          <span className="text-muted-foreground"> · {hint}</span>
        </p>
        {view.queueItem === null ? null : (
          <p className="line-clamp-2 text-xs break-words text-muted-foreground">
            {translate('fork.loops.adaptive.summary.queueItem', 'Queue item: {{item}}', {
              item: view.queueItem
            })}
          </p>
        )}
      </div>
      {view.evidenceIsCurrent ? null : (
        <p className="text-xs text-status-warning-foreground">
          {translate(
            'fork.loops.adaptive.summary.noEvidence',
            'Quirky has no evidence for this goal yet.'
          )}
        </p>
      )}
      {view.measure ? <Measure measure={view.measure} confirmReadings={confirmReadings} /> : null}
      {view.checks.length > 0 ? (
        <ul className="space-y-1">
          {view.checks.map((check) => (
            <CheckRow key={`${check.kind}:${check.id}`} check={check} />
          ))}
        </ul>
      ) : null}
      {view.progress === null ? null : (
        <p className="text-xs text-muted-foreground">
          {translate('fork.loops.adaptive.summary.progress', 'Since the last result: {{change}}', {
            change: progressLabel(view.progress)
          })}
        </p>
      )}
    </section>
  )
}

export function AdaptiveNextStep({
  next,
  reason
}: {
  next: AdaptiveLoopView['next']
  reason: string | null
}): React.JSX.Element {
  const title = translate('fork.loops.adaptive.summary.next', 'Next')
  return (
    <section aria-label={title} className="space-y-0.5">
      <h3 className={SECTION_HEADING}>{title}</h3>
      <p className="text-xs">
        {nextStepText(next.code)}
        {next.at === undefined ? null : (
          <span className="text-muted-foreground">
            {' '}
            {new Date(next.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
          </span>
        )}
      </p>
      {reason ? <p className="text-xs break-words text-muted-foreground">{reason}</p> : null}
    </section>
  )
}
