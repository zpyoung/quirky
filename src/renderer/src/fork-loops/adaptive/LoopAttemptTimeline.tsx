import { Lightbulb } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import type { AdaptiveLoopConfig } from '../../../../shared/fork-loops/adaptive-objective'
import type {
  LoopAttempt,
  LoopAttemptEvidence,
  LoopAttemptObservation
} from '../../../../shared/fork-loops/loop-attempt'
import { redactLoopAttemptText } from '../../../../shared/fork-loops/loop-attempt'
import { LOOP_ATTEMPT_ACTION } from '../../../../shared/fork-loops/loop-attempt-action'
import { attemptSession } from '../../../../shared/fork-loops/loop-attempt-session'
import type { LoopAgentSessionView } from '../../../../shared/fork-loops/loop-agent-report'
import type { LoopAttemptReport } from '../../../../shared/fork-loops/loop-attempt-report'
import type {
  LoopAttemptFinding,
  LoopSignalConfidence
} from '../../../../shared/fork-loops/loop-attempt-signals'
import { formatMicros } from '../../../../shared/fork-loops/loop-dollars'
import { rubricNames } from '../../../../shared/fork-loops/adaptive-signal-name'
import { checkReasonText, refusalOf } from '../../../../shared/fork-loops/loop-reason-text'
import type { IterationSummary } from '../../../../shared/fork-loops/loop-types'
import type { LoopHost } from '../loop-host'
import { formatLoopDuration } from '../loop-duration-text'
import { checkResultLabel } from './adaptive-status-labels'
import { agentAndModelText } from './loop-agents-text'
import { observedCheckLabel } from './IterationEvidenceSection'
import { loopReasonLabel } from './loop-reason-label'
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
  const amount = formatMicros(cost.micros)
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

/** What the loop did next. The host records it in English, so known actions are worded here. */
function actionText(action: string | null): string {
  switch (action) {
    case null:
      return translate('fork.loops.adaptive.attempts.action.none', 'Nothing yet')
    case LOOP_ATTEMPT_ACTION.completed:
      return translate('fork.loops.adaptive.evidence.action.succeeded', 'Finished the loop')
    case LOOP_ATTEMPT_ACTION.itemFinished:
      return translate(
        'fork.loops.adaptive.evidence.action.itemSucceeded',
        'Accepted the queue item'
      )
    case LOOP_ATTEMPT_ACTION.retried:
      return translate('fork.loops.adaptive.attempts.action.retried', 'Retried after a crash')
    case LOOP_ATTEMPT_ACTION.continued:
      return translate('fork.loops.adaptive.evidence.action.iterating', 'Started another iteration')
    case LOOP_ATTEMPT_ACTION.wentBack:
      return translate(
        'fork.loops.adaptive.attempts.action.wentBack',
        'Went back to an earlier result'
      )
    case LOOP_ATTEMPT_ACTION.freshSession:
      return translate(
        'fork.loops.adaptive.attempts.action.freshSession',
        'Started a fresh session'
      )
    case LOOP_ATTEMPT_ACTION.newApproach:
      return translate(
        'fork.loops.adaptive.attempts.action.newApproach',
        'Asked for a new approach'
      )
    case LOOP_ATTEMPT_ACTION.agentChanged:
      return translate('fork.loops.adaptive.attempts.action.agentChanged', 'Changed the agent')
    case LOOP_ATTEMPT_ACTION.raced:
      return translate('fork.loops.adaptive.attempts.action.raced', 'Tried competing approaches')
  }
  const { pausedPrefix } = LOOP_ATTEMPT_ACTION
  const reason = action.startsWith(pausedPrefix) ? action.slice(pausedPrefix.length) : ''
  return reason
    ? translate('fork.loops.adaptive.attempts.action.paused', 'Paused. {{reason}}', {
        reason: loopReasonLabel(refusalOf(reason))
      })
    : action
}

function evidenceLabel(kind: LoopAttemptEvidence['kind']): string {
  switch (kind) {
    case 'output':
      return translate('fork.loops.adaptive.attempts.evidence.output', 'agent output')
    case 'check':
      return translate('fork.loops.adaptive.attempts.evidence.check', 'check results')
    case 'evaluator':
      return translate('fork.loops.adaptive.attempts.evidence.evaluator', 'a model judgment')
    case 'tree':
      return translate('fork.loops.adaptive.attempts.evidence.tree', 'the files as they were')
    case 'checkpoint':
      return translate('fork.loops.adaptive.attempts.evidence.checkpoint', 'a checkpoint commit')
  }
}

const OUTCOME = { passed: 'pass', failed: 'fail', unknown: 'unknown' } as const

/** What the host measured, by the names the goal gives its checks. */
function verifiedText(
  { verified, scope }: LoopAttempt,
  adaptive: AdaptiveLoopConfig,
  revision: number
): string | null {
  const isCurrentGoal = scope.objectiveRevision === String(revision)
  const resultText = ({ id, outcome, summary }: LoopAttemptObservation): string => {
    const checkName = observedCheckLabel(adaptive, isCurrentGoal ? { signalId: id } : null)
    const nameOf = rubricNames(isCurrentGoal ? adaptive : undefined, { signalId: id })
    const reason = summary && checkReasonText(summary, loopReasonLabel, { nameOf, checkName })
    return `${checkName}: ${checkResultLabel(OUTCOME[outcome])}${reason ? ` · ${reason}` : ''}`
  }
  const { measurement } = verified
  const results = [
    ...(measurement ? [`${measurement.value} ${measurement.unit}`] : []),
    ...verified.observations
      .filter(({ source }) => source !== 'measure' || measurement === null)
      .map(resultText)
  ]
  return results.length > 0 ? results.join(', ') : null
}

type AttemptGoal = {
  adaptive: AdaptiveLoopConfig
  revision: number
  /** Every session the loop had; null when it only ever had one agent or the host can't say. */
  sessions: readonly LoopAgentSessionView[] | null
  onOpenIteration: (iteration: Pick<IterationSummary, 'n' | 'attempt'>) => void
}

function Attempt({
  attempt,
  goal: { adaptive, revision, sessions, onOpenIteration }
}: {
  attempt: LoopAttempt
  goal: AttemptGoal
}): React.JSX.Element {
  const { n, claimed, time, disposition, evidence, actionTaken } = attempt
  const approach = redactLoopAttemptText(claimed.approach)
  const session = sessions && attemptSession(attempt, sessions)
  const measured = verifiedText(attempt, adaptive, revision)
  const kinds = [...new Set(evidence.map(({ kind }) => evidenceLabel(kind)))]
  return (
    <li className="space-y-0.5 text-xs">
      <div className="flex items-baseline gap-2">
        <span className="w-7 shrink-0 text-muted-foreground">#{n}</span>
        <span className="min-w-0 flex-1 truncate">{dispositionLabel(disposition)}</span>
        <span className="shrink-0 text-muted-foreground">
          {`${durationText(time)} · ${costText(attempt)}`}
        </span>
      </div>
      {sessions === null ? null : (
        <p className="pl-9 break-words text-muted-foreground">
          {session
            ? agentAndModelText(session)
            : translate('fork.loops.adaptive.agents.attemptUnknown', 'Agent not recorded')}
        </p>
      )}
      <p className="pl-9 break-words">
        {translate('fork.loops.adaptive.attempts.verified', 'Quirky measured: {{result}}', {
          result: measured ?? translate('fork.loops.adaptive.evidence.notRecorded', 'Not recorded')
        })}
      </p>
      {approach ? (
        <p className="pl-9 break-words text-muted-foreground">
          {translate('fork.loops.adaptive.attempts.claimed', 'Agent said: {{approach}}', {
            approach
          })}
        </p>
      ) : null}
      <p className="pl-9 break-words text-muted-foreground">
        {translate('fork.loops.adaptive.attempts.then', 'Then: {{action}}', {
          action: actionText(actionTaken)
        })}
      </p>
      <div className="flex items-center gap-2 pl-9 text-muted-foreground">
        <span className="min-w-0 flex-1 break-words">
          {kinds.length > 0
            ? translate('fork.loops.adaptive.attempts.kept', 'Kept: {{evidence}}', {
                evidence: kinds.join(', ')
              })
            : null}
        </span>
        <Button
          variant="ghost"
          size="xs"
          aria-label={translate(
            'fork.loops.adaptive.attempts.openLabel',
            'Show the evidence of iteration {{n}}',
            { n }
          )}
          onClick={() => onOpenIteration({ n, attempt: attempt.attempt })}
        >
          {translate('fork.loops.adaptive.attempts.open', 'Show evidence')}
        </Button>
      </div>
    </li>
  )
}

function AttemptReport({
  report,
  goal
}: {
  report: LoopAttemptReport
  goal: AttemptGoal
}): React.JSX.Element {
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
              <Attempt key={`${attempt.n}:${attempt.attempt}`} attempt={attempt} goal={goal} />
            ))}
        </ul>
      )}
      {omitted > 0 ? (
        <p className="text-xs text-muted-foreground">
          {omitted === 1
            ? translate('fork.loops.adaptive.attempts.omitted_one', '1 older attempt not shown')
            : translate(
                'fork.loops.adaptive.attempts.omitted_other',
                '{{count}} older attempts not shown',
                { count: omitted }
              )}
        </p>
      ) : null}
    </>
  )
}

/** Every try with what the host measured, kept apart from what the agent said it did. */
export function LoopAttemptTimeline({
  loopId,
  host,
  version,
  namesAgents,
  ...goal
}: {
  loopId: string
  host: LoopHost
  version: string
  /** Whether more than one session could have made these, so each says which one did. */
  namesAgents: boolean
} & Omit<AttemptGoal, 'sessions'>): React.JSX.Element {
  return (
    <LoopReadSection
      title={translate('fork.loops.adaptive.attempts.title', 'Attempts')}
      host={host}
      version={version}
      read={async (api) => {
        const [report, agents] = await Promise.all([
          api.attempts(loopId, { limit: SHOWN_ATTEMPTS }),
          // the attempts are worth showing without their agents
          namesAgents ? api.agents(loopId).catch(() => null) : null
        ])
        return { report, sessions: agents?.sessions ?? null }
      }}
    >
      {({ report, sessions }) => <AttemptReport report={report} goal={{ ...goal, sessions }} />}
    </LoopReadSection>
  )
}
