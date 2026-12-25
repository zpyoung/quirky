import { translate } from '@/i18n/i18n'
import type { AdaptiveIterationDetail } from '../../../../shared/fork-loops/adaptive-iteration-detail'
import { redactObjectiveExplanation } from '../../../../shared/fork-loops/adaptive-iteration-detail'
import {
  OBJECTIVE_COMPARISON_ID,
  type AdaptiveLoopConfig
} from '../../../../shared/fork-loops/adaptive-objective'
import {
  iterationReason,
  observedSignalName,
  rubricNames
} from '../../../../shared/fork-loops/adaptive-signal-name'
import { CRITIC_SIGNAL_ID } from '../../../../shared/fork-loops/loop-critic-hold'
import type {
  ObjectiveExplanation,
  ObservationValue
} from '../../../../shared/fork-loops/adaptive-observation'
import { checkReasonText } from '../../../../shared/fork-loops/loop-reason-text'
import { SECTION_HEADING } from '../loop-rail-parts'
import { checkResultLabel, recommendationLabel } from './adaptive-status-labels'
import { loopReasonLabel } from './loop-reason-label'
import { versionComparisonLabel } from './version-comparison-label'

function notRecorded(): string {
  return translate('fork.loops.adaptive.evidence.notRecorded', 'Not recorded')
}

/** What an observation measured. Without an observation, or a name for it, it's an earlier goal's. */
export function observedCheckLabel(
  adaptive: AdaptiveLoopConfig,
  observation: Parameters<typeof observedSignalName>[1] | null
): string {
  const { objective } = adaptive
  if (
    observation?.signalId === OBJECTIVE_COMPARISON_ID &&
    objective.kind === 'improve' &&
    objective.comparison
  ) {
    return translate(
      'fork.loops.adaptive.comparison.check',
      'Comparison with the best earlier version'
    )
  }
  if (observation?.signalId === CRITIC_SIGNAL_ID) {
    return translate('fork.loops.adaptive.agents.critic.check', "The critic's review")
  }
  return (
    (observation && observedSignalName(adaptive, observation)) ??
    translate('fork.loops.adaptive.evidence.earlierCheck', 'A check from an earlier goal')
  )
}

function valueText(value: ObservationValue, reasonOf: (text: string) => string | null): string {
  const labelled = (result: 'fail' | 'unknown', text: string | undefined): string => {
    const reason = text === undefined ? null : reasonOf(text)
    return `${checkResultLabel(result)}${reason === null ? '' : ` · ${reason}`}`
  }
  switch (value.kind) {
    case 'pass':
      return checkResultLabel('pass')
    case 'fail':
      return labelled('fail', value.detail)
    case 'reading':
      return `${value.value} ${value.unit}`
    case 'comparison':
      return versionComparisonLabel(value.result)
    case 'unknown':
      return labelled('unknown', value.reason)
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

/** Evidence, advice, action and reason as four separate records, each saying when it is missing. */
export function IterationEvidenceSection({
  adaptive,
  goalRevision,
  detail
}: {
  adaptive: AdaptiveLoopConfig
  goalRevision: number | undefined
  detail: AdaptiveIterationDetail
}): React.JSX.Element {
  const { observations, judgments } = detail
  const reasonOf = (
    { signalId, objectiveRevision }: (typeof observations)[number],
    checkName: string,
    text: string
  ): string | null =>
    checkReasonText(text, loopReasonLabel, {
      nameOf: rubricNames(objectiveRevision === goalRevision ? adaptive : undefined, {
        signalId,
        judgments
      }),
      checkName
    })
  const explanation = detail.decision && redactObjectiveExplanation(detail.decision.explanation)
  const reason = explanation
    ? iterationReason(adaptive, explanation, detail, goalRevision, loopReasonLabel)
    : ''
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
              {observations.map((observation) => {
                const name = observedCheckLabel(adaptive, observation)
                return (
                  <li key={observation.seq}>
                    {`${name}: ${valueText(observation.value, (text) => reasonOf(observation, name, text))}`}
                  </li>
                )
              })}
            </ul>
          )}
        </Part>
        <Part title={translate('fork.loops.adaptive.evidence.recommended', 'What was recommended')}>
          {detail.recommendation ? recommendationLabel(detail.recommendation) : notRecorded()}
        </Part>
        <Part title={translate('fork.loops.adaptive.evidence.did', 'What Quirky did')}>
          {explanation ? actionText(explanation.outcome) : notRecorded()}
        </Part>
        <Part title={translate('fork.loops.adaptive.evidence.why', 'Why')}>
          {reason === '' ? notRecorded() : reason}
        </Part>
      </dl>
    </section>
  )
}
