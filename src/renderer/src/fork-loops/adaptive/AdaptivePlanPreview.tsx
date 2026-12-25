import { translate } from '@/i18n/i18n'
import type { AdaptiveLoopConfig } from '../../../../shared/fork-loops/adaptive-objective'
import { DEFAULT_CONFIRM_READINGS } from '../../../../shared/fork-loops/adaptive-objective'
import type { LoopConfig } from '../../../../shared/fork-loops/loop-types'
import { boundsText } from './adaptive-goal-text'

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
            : translate(
                'fork.loops.adaptive.preview.rubric',
                'Has a separate model judge {{count}} rubric criteria',
                { count: probe.rubric.rubric.criteria.length }
              )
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
  const confirm = translate(
    'fork.loops.adaptive.preview.confirm',
    'Quirky believes a change after {{count}} matching readings.',
    { count: readings }
  )
  if (objective.kind === 'maintain') {
    return [
      translate(
        'fork.loops.adaptive.preview.samples',
        'Runs {{command}} every {{minutes}} minutes.',
        {
          command,
          minutes: objective.sampleEveryMinutes
        }
      ),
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
        ])
  ]
}

function limitSentence(caps: LoopConfig['caps']): string {
  const limits = [
    ...(caps.maxIterations === undefined
      ? []
      : [
          translate('fork.loops.adaptive.preview.iterations', '{{count}} iterations', {
            count: caps.maxIterations
          })
        ]),
    ...(caps.maxActiveMinutes === undefined
      ? []
      : [
          translate('fork.loops.adaptive.preview.minutes', '{{count}} minutes running', {
            count: caps.maxActiveMinutes
          })
        ]),
    ...(caps.maxCostUsd === undefined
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
            ...goalSentences(adaptive),
            ...(adaptive.constraints ?? []).map(({ probe }) =>
              probe.kind === 'command'
                ? translate(
                    'fork.loops.adaptive.preview.constraint',
                    'Must also hold: {{command}}',
                    {
                      command: probe.command
                    }
                  )
                : translate(
                    'fork.loops.adaptive.preview.boundedConstraint',
                    'Must also hold: {{command}} stays {{bounds}}',
                    { command: probe.command, bounds: boundsText(probe.bounds, probe.unit) }
                  )
            ),
            limitSentence(caps)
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
