import { translate } from '@/i18n/i18n'
import { redactLoopAttemptText } from '../../../../shared/fork-loops/loop-attempt'
import type {
  LoopAgentChangeView,
  LoopAgentsReport,
  LoopCriticReviewView
} from '../../../../shared/fork-loops/loop-agent-report'
import type { LoopFinding } from '../../../../shared/fork-loops/loop-finding'
import { withReasonText } from '../../../../shared/fork-loops/loop-reason-text'
import { loopTimeText } from '../loop-time-text'
import { agentLabel, changeAgentNames } from './loop-agent-names'
import {
  agentAndModelText,
  changeDetailText,
  changeResultText,
  eligibilityText,
  pastStepText,
  reviewResultText,
  skipText,
  triggerText
} from './loop-agents-text'
import { loopReasonLabel } from './loop-reason-label'
import { LoopFindingRow } from './LoopFindingRow'

const SHOWN_ROWS = 10

function Group({
  title,
  omitted = 0,
  children
}: {
  title: string
  omitted?: number
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <section aria-label={title} className="space-y-1">
      <h4 className="text-xs font-medium">{title}</h4>
      <ul className="space-y-1.5">{children}</ul>
      {omitted > 0 ? (
        <p className="text-xs text-muted-foreground">
          {omitted === 1
            ? translate('fork.loops.adaptive.budget.omitted_one', '1 older entry not shown')
            : translate(
                'fork.loops.adaptive.budget.omitted_other',
                '{{count}} older entries not shown',
                { count: omitted }
              )}
        </p>
      ) : null}
    </section>
  )
}

function newestFirst<T>(entries: readonly T[]): { shown: T[]; omitted: number } {
  const shown = entries.slice(-SHOWN_ROWS).toReversed()
  return { shown, omitted: entries.length - shown.length }
}

function Change({
  change,
  report
}: {
  change: LoopAgentChangeView
  report: LoopAgentsReport
}): React.JSX.Element {
  const { afterIteration, at, detail, skipped, step, trigger } = change
  const memberName = (id: string): string => changeAgentNames({ from: id, to: id, at }, report).from
  return (
    <li className="space-y-0.5 text-xs">
      <p className="break-words">
        {translate(
          'fork.loops.adaptive.agents.change.line',
          'After iteration {{n}}: {{step}}, because {{reason}}',
          {
            n: afterIteration,
            step: pastStepText(step, changeAgentNames(change, report)),
            reason: triggerText(trigger.kind)
          }
        )}
      </p>
      <p className="text-muted-foreground">{`${changeResultText(change)} · ${loopTimeText(at)}`}</p>
      {trigger.attempts.length > 0 ? (
        <p className="text-muted-foreground">
          {translate('fork.loops.adaptive.agents.change.basedOn', 'Based on: {{attempts}}', {
            attempts: trigger.attempts.map(({ n }) => `#${n}`).join(', ')
          })}
        </p>
      ) : null}
      {detail === null ? null : <p className="break-words">{changeDetailText(detail)}</p>}
      {skipped.length > 0 ? (
        <div className="text-muted-foreground">
          <p>{translate('fork.loops.adaptive.agents.change.passedOver', 'Passed over')}</p>
          <ul className="list-disc space-y-0.5 pl-4">
            {skipped.map((skip) => (
              <li key={`${skip.step}:${skip.member ?? ''}:${skip.reason}`} className="break-words">
                {skipText(skip, skip.member === undefined ? '' : memberName(skip.member))}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </li>
  )
}

function Review({ review }: { review: LoopCriticReviewView }): React.JSX.Element {
  const { at, critic, n, reason, result, unsupported } = review
  const { model, reportedModel } = critic
  const because = redactLoopAttemptText(reason)
  return (
    <li className="space-y-0.5 text-xs">
      <p className="break-words">
        {translate(
          'fork.loops.adaptive.agents.review.line',
          'Review {{review}}, iteration {{n}}: {{result}}',
          { review: review.review, n, result: reviewResultText(result) }
        )}
      </p>
      <p className="break-words text-muted-foreground">
        {[
          agentLabel(critic.agent),
          reportedModel === null
            ? translate('fork.loops.adaptive.agents.model.requested', '{{model}} requested', {
                model
              })
            : translate('fork.loops.adaptive.agents.model.used', '{{model}} used', {
                model: reportedModel
              }),
          loopTimeText(at)
        ].join(' · ')}
      </p>
      {because === null ? null : (
        <p className="break-words">{withReasonText(because, loopReasonLabel)}</p>
      )}
      {unsupported.length > 0 ? (
        <p className="text-muted-foreground">
          {unsupported.length === 1
            ? translate(
                'fork.loops.adaptive.agents.review.unsupported_one',
                "1 objection wasn't counted, because the work doesn't show it."
              )
            : translate(
                'fork.loops.adaptive.agents.review.unsupported_other',
                "{{count}} objections weren't counted, because the work doesn't show them.",
                { count: unsupported.length }
              )}
        </p>
      ) : null}
    </li>
  )
}

function Findings({
  report,
  revision,
  busy,
  onDismiss
}: {
  report: LoopAgentsReport
  revision: number
  busy: boolean
  onDismiss: (findingId: string, reason: string) => void
}): React.JSX.Element | null {
  const { findings, plan } = report
  const holdsWork = ({ state, objectiveRevision }: LoopFinding): boolean =>
    state === 'open' && objectiveRevision === revision
  const open = findings.filter(holdsWork)
  const closed = newestFirst(findings.filter((finding) => !holdsWork(finding)))
  if (findings.length === 0) {
    return null
  }
  const row = { critic: plan.critic, revision, busy }
  return (
    <Group
      title={translate('fork.loops.adaptive.agents.finding.title', 'Findings')}
      omitted={closed.omitted}
    >
      {open.map((finding) => (
        <LoopFindingRow
          key={finding.id}
          {...row}
          finding={finding}
          onDismiss={(reason) => onDismiss(finding.id, reason)}
        />
      ))}
      {closed.shown.map((finding) => (
        <LoopFindingRow key={finding.id} {...row} finding={finding} />
      ))}
    </Group>
  )
}

/** Who may work on the loop, every change with what it led to, and what the critic found. */
export function LoopAgentsReportView({
  report,
  revision,
  busy,
  onDismiss
}: {
  report: LoopAgentsReport
  /** The goal's revision now; an older goal's findings are history. */
  revision: number
  busy: boolean
  onDismiss: (findingId: string, reason: string) => void
}): React.JSX.Element {
  const changes = newestFirst(report.changes)
  const reviews = newestFirst(report.reviews)
  return (
    <div className="space-y-3">
      <Findings report={report} revision={revision} busy={busy} onDismiss={onDismiss} />
      {reviews.shown.length > 0 ? (
        <Group
          title={translate('fork.loops.adaptive.agents.review.title', 'Reviews')}
          omitted={reviews.omitted}
        >
          {reviews.shown.map((review) => (
            <Review key={review.review} review={review} />
          ))}
        </Group>
      ) : null}
      {report.members.length > 1 ? (
        <Group
          title={translate('fork.loops.adaptive.agents.member.title', 'Agents this loop may use')}
        >
          {report.members.map((member) => (
            <li key={member.id} className="space-y-0.5 text-xs">
              <p className="break-words">
                {[
                  agentAndModelText(member),
                  ...(member.effort === null
                    ? []
                    : [
                        translate('fork.loops.adaptive.agents.member.effort', '{{effort}} effort', {
                          effort: member.effort
                        })
                      ])
                ].join(' · ')}
              </p>
              <p className="break-words text-muted-foreground">{eligibilityText(member)}</p>
            </li>
          ))}
        </Group>
      ) : null}
      {changes.shown.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {translate('fork.loops.adaptive.agents.change.empty', 'No changes yet')}
        </p>
      ) : (
        <Group
          title={translate('fork.loops.adaptive.agents.change.title', 'Changes')}
          omitted={changes.omitted}
        >
          {changes.shown.map((change) => (
            <Change key={change.seq} change={change} report={report} />
          ))}
        </Group>
      )}
    </div>
  )
}
