import { translate } from '@/i18n/i18n'
import type {
  RefereeAction,
  RefereeProgress,
  RefereeRecord
} from '../../../packages/plugin-sdk/referee'
import { formatDollars } from '../../../shared/fork-loops/loop-dollars'

function actionLabel(action: RefereeAction): string {
  switch (action) {
    case 'continue':
      return translate('fork.loops.referee.action.continue', 'Keep going')
    case 'reset':
      return translate('fork.loops.referee.action.reset', 'Start again in a new session')
    case 'pivot':
      return translate('fork.loops.referee.action.pivot', 'Try a different approach')
    case 'rotate':
      return translate('fork.loops.referee.action.rotate', 'Hand it to a different agent')
    case 'backtrack':
      return translate('fork.loops.referee.action.backtrack', 'Go back to the best result')
    case 'explore':
      return translate('fork.loops.referee.action.explore', 'Try alternatives side by side')
    case 'wait':
      return translate('fork.loops.referee.action.wait', 'Wait')
    case 'escalate':
      return translate('fork.loops.referee.action.escalate', 'Ask you')
    case 'terminate':
      return translate('fork.loops.referee.action.terminate', 'Stop')
  }
}

const REASON_TEXT = new Map<string, () => string>([
  [
    'external_wait',
    () => translate('fork.loops.referee.reason.externalWait', 'it is waiting for something else')
  ],
  [
    'allowance_spent',
    () => translate('fork.loops.referee.reason.allowanceSpent', 'a limit is used up')
  ],
  [
    'acceptance_undecided',
    () =>
      translate(
        'fork.loops.referee.reason.acceptanceUndecided',
        'every check passes, but the loop has not confirmed the result'
      )
  ],
  [
    'insufficient_data',
    () =>
      translate('fork.loops.referee.reason.insufficientData', 'the last result was not measured')
  ],
  [
    'making_gains',
    () => translate('fork.loops.referee.reason.makingGains', 'the last iteration was a real gain')
  ],
  [
    'still_exploring',
    () => translate('fork.loops.referee.reason.stillExploring', 'it is too early to judge')
  ],
  [
    'repeated_once',
    () => translate('fork.loops.referee.reason.repeatedOnce', 'the same result came back only once')
  ],
  [
    'novel_work',
    () => translate('fork.loops.referee.reason.novelWork', 'it is trying something new')
  ],
  [
    'results_changing',
    () => translate('fork.loops.referee.reason.resultsChanging', 'the results still change')
  ],
  [
    'worse_than_checkpoint',
    () =>
      translate(
        'fork.loops.referee.reason.worseThanCheckpoint',
        'the results stay worse than the best checkpoint'
      )
  ],
  [
    'alternating_approaches',
    () =>
      translate(
        'fork.loops.referee.reason.alternatingApproaches',
        'it goes back and forth between approaches that failed'
      )
  ],
  [
    'gains_too_small',
    () =>
      translate(
        'fork.loops.referee.reason.gainsTooSmall',
        'the same approach brings gains too small to count'
      )
  ],
  [
    'approach_repeated',
    () =>
      translate(
        'fork.loops.referee.reason.approachRepeated',
        'the same approach keeps ending in the same failure'
      )
  ],
  [
    'no_gain_after_reset',
    () =>
      translate('fork.loops.referee.reason.noGainAfterReset', 'a new session did not help either')
  ]
])

function vetoText(reason: string): string {
  switch (reason) {
    case 'advisory_only':
      return translate('fork.loops.referee.veto.advisoryOnly', 'this loop only shows advice')
    case 'unsupported_action':
      return translate('fork.loops.referee.veto.unsupported', 'this loop is not set up to do it')
    case 'low_confidence':
      return translate('fork.loops.referee.veto.lowConfidence', 'the evidence is not strong enough')
    case 'cooling_down':
      return translate('fork.loops.referee.veto.coolingDown', 'it changed course too recently')
    case 'hard_cap':
      return translate(
        'fork.loops.referee.veto.freshStartsUsed',
        'its limit on fresh starts is used up'
      )
    case 'decision_overtaken':
      return translate(
        'fork.loops.referee.veto.overtaken',
        'the loop was stopped, paused or changed in the meantime'
      )
    default:
      return translate(
        'fork.loops.referee.veto.unusable',
        'the advice could not be used ({{code}})',
        {
          code: reason
        }
      )
  }
}

function progressText(progress: RefereeProgress): string {
  switch (progress) {
    case 'gain':
      return translate('fork.loops.referee.outcome.gain', 'Next iteration: a real gain')
    case 'small-gain':
      return translate(
        'fork.loops.referee.outcome.smallGain',
        'Next iteration: a gain too small to count'
      )
    case 'none':
      return translate('fork.loops.referee.outcome.none', 'Next iteration: no gain')
    case 'worse':
      return translate('fork.loops.referee.outcome.worse', 'Next iteration: worse')
    case 'unknown':
      return translate('fork.loops.referee.outcome.unknown', 'Next iteration: not measured')
  }
}

/** What was advised after this iteration, what the loop did about it, and how that turned out. */
export function LoopIterationAdvice({ record }: { record: RefereeRecord }): React.JSX.Element {
  const { recommendation, veto, outcome, source, cost } = record
  return (
    <div className="mt-2">
      <h4 className="text-xs text-muted-foreground">
        {translate('fork.loops.referee.heading', 'Progress advice')}
      </h4>
      {recommendation ? (
        <p className="mt-1 text-xs text-foreground">
          {translate('fork.loops.referee.because', '{{action}}: {{reason}}.', {
            action: actionLabel(recommendation.action),
            reason:
              REASON_TEXT.get(recommendation.reason)?.() ??
              recommendation.reason.replaceAll('_', ' ')
          })}
        </p>
      ) : null}
      <p className="mt-1 text-xs text-muted-foreground">
        {veto
          ? translate('fork.loops.referee.vetoed', 'Nothing changed: {{reason}}.', {
              reason: vetoText(veto.reason)
            })
          : translate('fork.loops.referee.followed', 'The loop followed this advice.')}
      </p>
      {outcome ? (
        <p className="mt-1 text-xs text-muted-foreground">{progressText(outcome.progress)}</p>
      ) : null}
      {source === 'provider' ? (
        <p className="mt-1 text-xs text-muted-foreground">
          {cost.usd === null
            ? translate('fork.loops.referee.costUnknown', 'Cost of the advice: unknown')
            : translate('fork.loops.referee.cost', 'Cost of the advice: {{amount}}', {
                amount: formatDollars(cost.usd)
              })}
        </p>
      ) : null}
    </div>
  )
}
