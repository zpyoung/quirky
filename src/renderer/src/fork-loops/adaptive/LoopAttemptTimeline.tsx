import { Lightbulb } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import type { LoopAttempt } from '../../../../shared/fork-loops/loop-attempt'
import { redactLoopAttemptText } from '../../../../shared/fork-loops/loop-attempt'
import type { LoopAttemptReport } from '../../../../shared/fork-loops/loop-attempt-report'
import type {
  LoopAttemptFinding,
  LoopSignalConfidence
} from '../../../../shared/fork-loops/loop-attempt-signals'
import type { LoopHost } from '../loop-host'
import { formatLoopDuration } from '../loop-duration-text'
import { microsText } from './loop-money-text'
import { LoopReadSection } from './LoopReadSection'

const SHOWN_ATTEMPTS = 20

function dispositionLabel(disposition: LoopAttempt['disposition']): string {
  switch (disposition) {
    case 'advanced':
      return translate('fork.loops.adaptive.progress.progress', 'Better')
    case 'unchanged':
      return translate('fork.loops.adaptive.progress.noMaterialChange', 'No real change')
    case 'regressed':
      return translate('fork.loops.adaptive.progress.regression', 'Worse')
    case 'unverified':
      return translate('fork.loops.adaptive.progress.unknown', 'Unknown')
    case 'crashed':
      return translate('fork.loops.rail.endReason.crashed', 'Agent crashed')
    case 'stopped':
      return translate('fork.loops.rail.endReason.stopped', 'Stopped')
    case 'interrupted':
      return translate('fork.loops.rail.endReason.interrupted', 'Interrupted')
  }
}

function costText({ cost }: LoopAttempt): string {
  if (cost.micros === null) {
    return translate('fork.loops.adaptive.attempts.costUnknown', 'cost not measured')
  }
  const amount = microsText(cost.micros)
  if (cost.quality === 'estimated') {
    return translate('fork.loops.adaptive.budget.quality.estimated', 'About {{amount}}', { amount })
  }
  return cost.quality === 'partial'
    ? translate('fork.loops.adaptive.judgment.costAtLeast', 'at least {{amount}}', { amount })
    : amount
}

function durationText({ activeMs, activeMsUnknown }: LoopAttempt['time']): string {
  return activeMsUnknown
    ? translate('fork.loops.adaptive.attempts.timeUnknown', 'time not measured')
    : formatLoopDuration(activeMs)
}

function findingText({ signal }: LoopAttemptFinding): string {
  switch (signal) {
    case 'stagnation':
      return translate(
        'fork.loops.adaptive.attempts.finding.stagnation',
        'Recent attempts have not moved the result.'
      )
    case 'alternation':
      return translate(
        'fork.loops.adaptive.attempts.finding.alternation',
        'Attempts are switching back and forth between the same states.'
      )
    case 'diminishing-returns':
      return translate(
        'fork.loops.adaptive.attempts.finding.diminishingReturns',
        'Each gain is smaller than the one before.'
      )
    case 'regression':
      return translate(
        'fork.loops.adaptive.attempts.finding.regression',
        'The result is worse than it was.'
      )
    case 'fixation':
      return translate(
        'fork.loops.adaptive.attempts.finding.fixation',
        'The agent keeps trying the same approach.'
      )
    case 'objective-drift':
      return translate(
        'fork.loops.adaptive.attempts.finding.objectiveDrift',
        'Recent work is outside the goal.'
      )
  }
}

function confidenceLabel(confidence: LoopSignalConfidence): string {
  switch (confidence) {
    case 'high':
      return translate('fork.loops.adaptive.attempts.confidence.high', 'high confidence')
    case 'medium':
      return translate('fork.loops.adaptive.attempts.confidence.medium', 'medium confidence')
    case 'low':
      return translate('fork.loops.adaptive.attempts.confidence.low', 'low confidence')
  }
}

function Finding({ finding }: { finding: LoopAttemptFinding }): React.JSX.Element {
  const attempts = finding.evidence.attempts.map(({ n }) => `#${n}`).join(', ')
  return (
    <li className="flex items-start gap-2 text-xs">
      <Lightbulb aria-hidden className="mt-0.5 size-3 shrink-0 text-muted-foreground" />
      <span className="min-w-0 break-words">
        {findingText(finding)}{' '}
        <span className="text-muted-foreground">
          {[confidenceLabel(finding.confidence), ...(attempts === '' ? [] : [attempts])].join(
            ' · '
          )}
        </span>
      </span>
    </li>
  )
}

function Attempt({ attempt }: { attempt: LoopAttempt }): React.JSX.Element {
  const { n, claimed, time, disposition } = attempt
  const approach = redactLoopAttemptText(claimed.approach)
  return (
    <li className="space-y-0.5 text-xs">
      <div className="flex items-baseline gap-2">
        <span className="w-7 shrink-0 text-muted-foreground">#{n}</span>
        <span className="min-w-0 flex-1 truncate">{dispositionLabel(disposition)}</span>
        <span className="shrink-0 text-muted-foreground">
          {`${durationText(time)} · ${costText(attempt)}`}
        </span>
      </div>
      {approach ? (
        <p className="pl-9 break-words text-muted-foreground">
          {translate('fork.loops.adaptive.attempts.claimed', 'Agent said: {{approach}}', {
            approach
          })}
        </p>
      ) : null}
    </li>
  )
}

function AttemptReport({ report }: { report: LoopAttemptReport }): React.JSX.Element {
  const { attempts, findings } = report
  const omitted = report.omitted + Math.max(0, attempts.length - SHOWN_ATTEMPTS)
  return (
    <>
      {findings.length > 0 ? (
        <div className="space-y-1">
          <p className="text-xs text-muted-foreground">
            {translate(
              'fork.loops.adaptive.attempts.advice',
              "Advice from Quirky. It doesn't change the loop."
            )}
          </p>
          <ul className="space-y-1">
            {findings.map((finding) => (
              <Finding key={finding.signal} finding={finding} />
            ))}
          </ul>
        </div>
      ) : null}
      {attempts.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {translate('fork.loops.adaptive.attempts.empty', 'No attempts recorded yet')}
        </p>
      ) : (
        <ul className="space-y-1.5">
          {attempts
            .slice(-SHOWN_ATTEMPTS)
            .toReversed()
            .map((attempt) => (
              <Attempt key={`${attempt.n}:${attempt.attempt}`} attempt={attempt} />
            ))}
        </ul>
      )}
      {omitted > 0 ? (
        <p className="text-xs text-muted-foreground">
          {translate('fork.loops.adaptive.attempts.omitted', '{{count}} older attempts not shown', {
            count: omitted
          })}
        </p>
      ) : null}
    </>
  )
}

/** Every try with what the host measured, kept apart from what the agent said it did. */
export function LoopAttemptTimeline({
  loopId,
  host,
  version
}: {
  loopId: string
  host: LoopHost
  version: string
}): React.JSX.Element {
  return (
    <LoopReadSection
      title={translate('fork.loops.adaptive.attempts.title', 'Attempts')}
      host={host}
      version={version}
      read={(api) => api.attempts(loopId, { limit: SHOWN_ATTEMPTS })}
    >
      {(report) => <AttemptReport report={report} />}
    </LoopReadSection>
  )
}
