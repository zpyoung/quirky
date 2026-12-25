import { translate } from '@/i18n/i18n'
import type { AdaptiveLoopConfig } from '../../../../shared/fork-loops/adaptive-objective'
import { limitBounds } from '../../../../shared/fork-loops/adaptive-evidence-groups'
import {
  DEFAULT_CONFIRM_READINGS,
  tradeoffMetrics
} from '../../../../shared/fork-loops/adaptive-objective'
import type { LoopConfig } from '../../../../shared/fork-loops/loop-types'
import { boundsText } from './adaptive-goal-text'
import { measuredName } from './loop-result-text'

function rubricText(count: number): string {
  return count === 1
    ? translate(
        'fork.loops.adaptive.preview.rubric_one',
        'Has a separate model judge 1 rubric criterion'
      )
    : translate(
        'fork.loops.adaptive.preview.rubric_other',
        'Has a separate model judge {{count}} rubric criteria',
        { count }
      )
}

function confirmText(count: number): string {
  return count === 1
    ? translate(
        'fork.loops.adaptive.preview.confirm_one',
        'Quirky believes a change after 1 reading.'
      )
    : translate(
        'fork.loops.adaptive.preview.confirm_other',
        'Quirky believes a change after {{count}} matching readings.',
        { count }
      )
}

function sampleText(command: string, minutes: number): string {
  return minutes === 1
    ? translate('fork.loops.adaptive.preview.samples_one', 'Runs {{command}} every minute.', {
        command
      })
    : translate(
        'fork.loops.adaptive.preview.samples_other',
        'Runs {{command}} every {{minutes}} minutes.',
        { command, minutes }
      )
}

/** The other numbers results are compared on, and who picks between the results. */
function tradeoffSentences(adaptive: AdaptiveLoopConfig): string[] {
  const { objective } = adaptive
  const metrics = tradeoffMetrics(objective)
  if (objective.kind !== 'improve' || metrics.length === 0) {
    return []
  }
  const order = objective.tradeoffs?.order
  return [
    ...metrics.flatMap((metric) => {
      const { command, confirmReadings: count = DEFAULT_CONFIRM_READINGS, id, unit } = metric
      const name = measuredName(adaptive, id)
      const better =
        metric.direction === 'increase'
          ? translate('fork.loops.adaptive.preview.higher', 'Higher {{unit}} is better.', { unit })
          : translate('fork.loops.adaptive.preview.lower', 'Lower {{unit}} is better.', { unit })
      const bounds = limitBounds(metric)
      return [
        count === 1
          ? translate(
              'fork.loops.adaptive.preview.alsoMeasures_one',
              'Also measures {{name}}: runs {{command}} once after each iteration. {{better}}',
              { name, command, better }
            )
          : translate(
              'fork.loops.adaptive.preview.alsoMeasures_other',
              'Also measures {{name}}: runs {{command}} {{count}} times after each iteration. {{better}}',
              { name, command, count, better }
            ),
        ...(bounds
          ? [
              translate(
                'fork.loops.adaptive.preview.boundedConstraint',
                'Must also hold: {{command}} stays {{bounds}}',
                { command, bounds: boundsText(bounds, unit) }
              )
            ]
          : [])
      ]
    }),
    order
      ? translate(
          'fork.loops.adaptive.preview.picksResult',
          'Prefers the result that does best, in this order: {{names}}. Asks you when that settles nothing.',
          { names: order.map((id) => measuredName(adaptive, id)).join(', ') }
        )
      : translate(
          'fork.loops.adaptive.preview.asksResult',
          'Asks you which result to prefer when they trade one number for another.'
        )
  ]
}

/** What a goal measures and what must also hold, in the words both setup views use. */
export function planSentences(adaptive: AdaptiveLoopConfig): string[] {
  return [
    ...goalSentences(adaptive),
    ...tradeoffSentences(adaptive),
    ...(adaptive.constraints ?? []).map(({ probe }) =>
      probe.kind === 'command'
        ? translate('fork.loops.adaptive.preview.constraint', 'Must also hold: {{command}}', {
            command: probe.command
          })
        : translate(
            'fork.loops.adaptive.preview.boundedConstraint',
            'Must also hold: {{command}} stays {{bounds}}',
            { command: probe.command, bounds: boundsText(probe.bounds, probe.unit) }
          )
    )
  ]
}

function goalSentences({ objective }: AdaptiveLoopConfig): string[] {
  if (objective.kind === 'complete') {
    return objective.signals.map(({ probe, required, runWhen }) => {
      const what =
        probe.kind === 'command'
          ? translate('fork.loops.adaptive.preview.runs', 'Runs {{command}}', {
              command: probe.command
            })
          : probe.kind === 'evaluator'
            ? translate(
                'fork.loops.adaptive.preview.judges',
                'Asks a second agent whether: {{condition}}',
                {
                  condition: probe.condition
                }
              )
            : rubricText(probe.rubric.rubric.criteria.length)
      const when =
        runWhen === 'on-claim'
          ? translate('fork.loops.adaptive.preview.onClaim', 'when the agent says it is done')
          : translate('fork.loops.adaptive.preview.everyIteration', 'after each iteration')
      return required
        ? translate('fork.loops.adaptive.preview.required', '{{what}}, {{when}}. Must pass.', {
            what,
            when
          })
        : translate('fork.loops.adaptive.preview.optional', '{{what}}, {{when}}. Optional.', {
            what,
            when
          })
    })
  }
  const { metric } = objective
  const { unit, command, confirmReadings: readings = DEFAULT_CONFIRM_READINGS } = metric
  const confirm = confirmText(readings)
  if (objective.kind === 'maintain') {
    return [
      sampleText(command, objective.sampleEveryMinutes),
      translate(
        'fork.loops.adaptive.preview.healthy',
        'Healthy is {{bounds}}. The agent works only when it drifts out.',
        { bounds: boundsText(objective.healthy, unit) }
      ),
      confirm
    ]
  }
  return [
    translate('fork.loops.adaptive.preview.measures', 'Runs {{command}} after each iteration.', {
      command
    }),
    objective.direction === 'increase'
      ? translate('fork.loops.adaptive.preview.higher', 'Higher {{unit}} is better.', { unit })
      : translate('fork.loops.adaptive.preview.lower', 'Lower {{unit}} is better.', { unit }),
    translate(
      'fork.loops.adaptive.preview.minimumChange',
      "A change under {{change}} {{unit}} doesn't count.",
      { change: objective.minimumChange, unit }
    ),
    confirm,
    ...(objective.target === undefined
      ? []
      : [
          translate('fork.loops.adaptive.preview.target', 'Finishes at {{target}} {{unit}}.', {
            target: objective.target,
            unit
          })
        ]),
    ...(objective.comparison
      ? [
          translate(
            'fork.loops.adaptive.preview.compares',
            "When that number doesn't change enough, has a separate model compare the result with the best earlier version."
          )
        ]
      : [])
  ]
}

function iterationsText(count: number): string {
  return count === 1
    ? translate('fork.loops.adaptive.preview.iterations_one', '1 iteration')
    : translate('fork.loops.adaptive.preview.iterations_other', '{{count}} iterations', { count })
}

function minutesText(count: number): string {
  return count === 1
    ? translate('fork.loops.adaptive.preview.minutes_one', '1 minute running')
    : translate('fork.loops.adaptive.preview.minutes_other', '{{count}} minutes running', { count })
}

function isLimit(value: number | undefined): value is number {
  return value !== undefined && Number.isFinite(value) && value > 0
}

/** Null when a limit is typed but isn't one yet, since "no limit" would be wrong. */
function limitSentence(caps: LoopConfig['caps']): string | null {
  const values = [caps.maxIterations, caps.maxActiveMinutes, caps.maxCostUsd]
  if (values.some((value) => value !== undefined) && !values.some(isLimit)) {
    return null
  }
  const limits = [
    ...(isLimit(caps.maxIterations) ? [iterationsText(caps.maxIterations)] : []),
    ...(isLimit(caps.maxActiveMinutes) ? [minutesText(caps.maxActiveMinutes)] : []),
    ...(!isLimit(caps.maxCostUsd)
      ? []
      : [
          translate('fork.loops.adaptive.preview.cost', '${{amount}} of reported cost', {
            amount: caps.maxCostUsd
          })
        ])
  ]
  return limits.length === 0
    ? translate(
        'fork.loops.adaptive.preview.noLimit',
        'No limit set. The loop runs until the goal is met or you stop it.'
      )
    : translate('fork.loops.adaptive.preview.limits', 'Pauses at: {{limits}}.', {
        limits: limits.join(' · ')
      })
}

/** Plain sentences read from the config that will be sent, never from the form's text. */
export function AdaptivePlanPreview({
  adaptive,
  caps
}: {
  adaptive: AdaptiveLoopConfig | null
  caps: LoopConfig['caps']
}): React.JSX.Element {
  const title = translate('fork.loops.adaptive.preview.title', 'What Quirky will measure')
  const limits = limitSentence(caps)
  return (
    <section aria-label={title} className="space-y-2 rounded-md border border-border bg-card p-3">
      <h4 className="text-xs font-medium">{title}</h4>
      {adaptive ? (
        <ul className="space-y-1 text-xs text-muted-foreground">
          {[
            ...(adaptive.evidenceScope === 'queue-item'
              ? [
                  translate(
                    'fork.loops.adaptive.preview.eachItem',
                    'Each queue item must prove the goal before the next one starts.'
                  )
                ]
              : []),
            ...planSentences(adaptive),
            ...(limits === null ? [] : [limits])
          ].map((sentence) => (
            <li key={sentence} className="break-words">
              {sentence}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-muted-foreground">
          {translate(
            'fork.loops.adaptive.preview.incomplete',
            'Complete the goal to see what is measured.'
          )}
        </p>
      )}
    </section>
  )
}
