import { translate } from '@/i18n/i18n'
import type { AdaptiveIterationDetail } from '../../../../shared/fork-loops/adaptive-iteration-detail'
import { redactObjectiveExplanation } from '../../../../shared/fork-loops/adaptive-iteration-detail'
import {
  OBJECTIVE_METRIC_ID,
  type AdaptiveLoopConfig
} from '../../../../shared/fork-loops/adaptive-objective'
import type {
  ObjectiveExplanation,
  ObservationValue
} from '../../../../shared/fork-loops/adaptive-observation'
import { SECTION_HEADING } from '../loop-rail-parts'
import { checkResultLabel } from './adaptive-status-labels'

function notRecorded(): string {
  return translate('fork.loops.adaptive.evidence.notRecorded', 'Not recorded')
}

function valueText(value: ObservationValue): string {
  switch (value.kind) {
    case 'pass':
      return checkResultLabel('pass')
    case 'fail':
      return value.detail === undefined
        ? checkResultLabel('fail')
        : `${checkResultLabel('fail')} · ${value.detail}`
    case 'reading':
      return `${value.value} ${value.unit}`
    case 'unknown':
      return `${checkResultLabel('unknown')} · ${value.reason}`
  }
}

/** The host's own decision. Success is only claimed for what it recorded as proven. */
function actionText(outcome: ObjectiveExplanation['outcome']): string {
  switch (outcome) {
    case 'observing':
      return translate('fork.loops.adaptive.evidence.action.observing', 'Measured the result again')
    case 'iterating':
      return translate('fork.loops.adaptive.evidence.action.iterating', 'Started another iteration')
    case 'waiting':
      return translate('fork.loops.adaptive.evidence.action.waiting', 'Waited')
    case 'item-succeeded':
      return translate(
        'fork.loops.adaptive.evidence.action.itemSucceeded',
        'Accepted the queue item'
      )
    case 'succeeded':
      return translate('fork.loops.adaptive.evidence.action.succeeded', 'Finished the loop')
    case 'capped':
      return translate('fork.loops.adaptive.evidence.action.capped', 'Paused at a limit')
    case 'best-effort':
      return translate(
        'fork.loops.adaptive.evidence.action.bestEffort',
        'Paused with the best result so far'
      )
    case 'paused':
      return translate('fork.loops.adaptive.evidence.action.paused', 'Paused')
    case 'stopped':
      return translate('fork.loops.adaptive.evidence.action.stopped', 'Stopped')
  }
}

function Part({
  title,
  children
}: {
  title: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="space-y-0.5">
      <dt className="text-xs text-muted-foreground">{title}</dt>
      <dd className="space-y-0.5 text-xs break-words">{children}</dd>
    </div>
  )
}

function labelOf(adaptive: AdaptiveLoopConfig, signalId: string): string {
  const { objective, constraints = [] } = adaptive
  if (signalId === OBJECTIVE_METRIC_ID && objective.kind !== 'complete') {
    return (
      objective.metric.label ??
      translate('fork.loops.adaptive.evidence.metric', 'The measured number')
    )
  }
  const named = [...(objective.kind === 'complete' ? objective.signals : []), ...constraints].find(
    ({ id }) => id === signalId
  )
  return named?.label ?? signalId
}

/** Evidence, advice, action and reason as four separate records, each saying when it is missing. */
export function IterationEvidenceSection({
  adaptive,
  detail
}: {
  adaptive: AdaptiveLoopConfig
  detail: AdaptiveIterationDetail
}): React.JSX.Element {
  const { observations } = detail
  const explanation = detail.decision && redactObjectiveExplanation(detail.decision.explanation)
  const title = translate('fork.loops.adaptive.evidence.title', 'Evidence')
  return (
    <section aria-label={title} className="mt-3 space-y-2">
      <h4 className={SECTION_HEADING}>{title}</h4>
      <dl className="space-y-2">
        <Part title={translate('fork.loops.adaptive.evidence.measured', 'What was measured')}>
          {observations.length === 0 ? (
            notRecorded()
          ) : (
            <ul className="space-y-0.5">
              {observations.map(({ seq, signalId, value }) => (
                <li key={seq}>{`${labelOf(adaptive, signalId)}: ${valueText(value)}`}</li>
              ))}
            </ul>
          )}
        </Part>
        {/* no host records a recommendation yet, and the action must not stand in for one */}
        <Part title={translate('fork.loops.adaptive.evidence.recommended', 'What was recommended')}>
          {notRecorded()}
        </Part>
        <Part title={translate('fork.loops.adaptive.evidence.did', 'What Quirky did')}>
          {explanation ? actionText(explanation.outcome) : notRecorded()}
        </Part>
        <Part title={translate('fork.loops.adaptive.evidence.why', 'Why')}>
          {explanation?.detail ? explanation.detail : notRecorded()}
        </Part>
      </dl>
    </section>
  )
}
