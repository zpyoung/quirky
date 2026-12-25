import { translate } from '@/i18n/i18n'
import type { MetricBounds } from '../../../../shared/fork-loops/adaptive-objective'
import type { AdaptiveGoalKind } from './adaptive-draft-state'

export function goalText(goal: AdaptiveGoalKind): { label: string; hint: string } {
  switch (goal) {
    case 'complete':
      return {
        label: translate('fork.loops.adaptive.goal.complete', 'Complete'),
        hint: translate(
          'fork.loops.adaptive.goal.completeHint',
          'Stop when every required check passes.'
        )
      }
    case 'improve':
      return {
        label: translate('fork.loops.adaptive.goal.improve', 'Improve'),
        hint: translate('fork.loops.adaptive.goal.improveHint', 'Move a number in one direction.')
      }
    case 'maintain':
      return {
        label: translate('fork.loops.adaptive.goal.maintain', 'Maintain'),
        hint: translate(
          'fork.loops.adaptive.goal.maintainHint',
          'Check on a schedule and only do work when something drifts.'
        )
      }
  }
}

export function boundsText({ min, max }: MetricBounds, unit: string): string {
  if (min === undefined) {
    return translate('fork.loops.adaptive.bounds.atMost', 'at most {{max}} {{unit}}', {
      max,
      unit
    })
  }
  return max === undefined
    ? translate('fork.loops.adaptive.bounds.atLeast', 'at least {{min}} {{unit}}', { min, unit })
    : translate('fork.loops.adaptive.bounds.between', '{{min}} to {{max}} {{unit}}', {
        min,
        max,
        unit
      })
}
