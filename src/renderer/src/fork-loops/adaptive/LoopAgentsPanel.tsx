import { useState } from 'react'
import { translate } from '@/i18n/i18n'
import { LOOPS_AGENTS_RUNTIME_CAPABILITY } from '../../../../shared/fork-loops/capability'
import type { LoopAgentsSummary } from '../../../../shared/fork-loops/loop-agent-report'
import type { LoopSnapshot } from '../../../../shared/fork-loops/loop-types'
import type { LoopHost } from '../loop-host'
import { loopHostApi } from '../loop-host-api'
import { SECTION_HEADING } from '../loop-rail-parts'
import { planMemberName } from './loop-agent-names'
import {
  agentAndModelText,
  changingText,
  nextAgentStepText,
  pastStepText,
  triggerText
} from './loop-agents-text'
import { LoopAgentsReportView } from './LoopAgentsReportView'
import { LoopReadSection } from './LoopReadSection'

/** Pauses whose text sends the person here for the reason. */
const EXPLAINED_HERE: ReadonlySet<string | undefined> = new Set([
  'no-eligible-agent',
  'critic-rounds-used',
  'critic-unavailable'
])

function Fact({
  label,
  children
}: {
  label: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="space-y-0.5">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="break-words">{children}</dd>
    </div>
  )
}

function whyText(
  { builder, lastChange }: LoopAgentsSummary,
  nameOf: (member: string) => string
): string {
  if (lastChange === null) {
    return builder.isMain
      ? translate('fork.loops.adaptive.agents.now.chosen', 'It is the agent you chose')
      : translate('fork.loops.adaptive.agents.now.unknown', 'Not recorded')
  }
  return translate('fork.loops.adaptive.agents.now.change', '{{step}}, because {{reason}}', {
    step: pastStepText(lastChange.step, {
      from: nameOf(lastChange.from),
      to: nameOf(lastChange.to)
    }),
    reason: triggerText(lastChange.trigger)
  })
}

/** Who works on the loop and why, what comes next, and what the changes and the critic brought. */
export function LoopAgentsPanel({
  loop,
  summary,
  host,
  capabilities
}: {
  loop: LoopSnapshot
  summary: LoopAgentsSummary
  host: LoopHost
  capabilities: readonly string[] | null
}): React.JSX.Element {
  const [answers, setAnswers] = useState(0)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const { blocked, target } = host
  const { builder, changesUsed, changing, maxChanges, next, openFindings } = summary
  const revision = loop.objective?.revision ?? 1
  const nameOf = (member: string): string => planMemberName(loop, member)
  const title = translate('fork.loops.adaptive.agents.title', 'Agents')
  const plan = loop.config.agents
  const canChange = summary.level !== 'keep-going' || plan?.rotateEvery !== undefined
  const hasEnded = loop.state === 'completed' || loop.state === 'stopped'

  const dismiss = async (findingId: string, reason: string): Promise<void> => {
    if (!target) {
      return
    }
    setSending(true)
    setError(null)
    try {
      await loopHostApi(target).dismissFinding({ loopId: loop.id, findingId, reason })
    } catch (caught) {
      setError(
        caught instanceof Error && caught.message
          ? caught.message
          : translate('fork.loops.rail.actionFailed', 'That did not go through. Try again.')
      )
    } finally {
      setSending(false)
      // also after a refusal, which means that the findings on screen are old
      setAnswers((count) => count + 1)
    }
  }

  return (
    <section aria-label={title} className="space-y-2">
      <h3 className={SECTION_HEADING}>{title}</h3>
      <dl className="space-y-1.5 text-xs">
        <Fact label={translate('fork.loops.adaptive.agents.now.label', 'Works on it')}>
          {`${agentAndModelText(builder)} · ${
            builder.sinceIteration === null
              ? translate('fork.loops.adaptive.agents.now.notStarted', 'not started yet')
              : translate('fork.loops.adaptive.agents.now.since', 'since iteration {{n}}', {
                  n: builder.sinceIteration
                })
          }`}
        </Fact>
        <Fact label={translate('fork.loops.adaptive.agents.now.why', 'Why')}>
          {whyText(summary, nameOf)}
        </Fact>
        {next === null || changing !== null || hasEnded ? null : (
          <Fact label={translate('fork.loops.adaptive.agents.next.label', 'Next')}>
            {nextAgentStepText(next, nameOf)}
          </Fact>
        )}
        {changesUsed > 0 || canChange ? (
          <Fact label={translate('fork.loops.adaptive.agents.now.used', 'Changes used')}>
            {translate('fork.loops.rail.meter.ofCap', '{{spent}} of {{cap}}', {
              spent: changesUsed,
              cap: maxChanges
            })}
          </Fact>
        ) : null}
      </dl>
      {changing === null ? null : (
        <p role="status" className="text-xs">
          {changingText(changing, nameOf(changing.to))}
        </p>
      )}
      {openFindings > 0 ? (
        <p className="text-xs text-status-warning-foreground">
          {openFindings === 1
            ? translate(
                'fork.loops.adaptive.agents.finding.count_one',
                'The critic has 1 open finding. The loop finishes only without open findings.'
              )
            : translate(
                'fork.loops.adaptive.agents.finding.count_other',
                'The critic has {{count}} open findings. The loop finishes only without open findings.',
                { count: openFindings }
              )}
        </p>
      ) : null}
      {capabilities?.includes(LOOPS_AGENTS_RUNTIME_CAPABILITY) ? (
        <LoopReadSection
          title={translate('fork.loops.adaptive.agents.details', 'Changes and findings')}
          host={host}
          // an answered finding must not close the section it was answered in
          defaultOpen={
            answers > 0 || (loop.state === 'paused' && EXPLAINED_HERE.has(loop.pauseDetail))
          }
          version={JSON.stringify([
            loop.id,
            loop.state,
            loop.pauseDetail,
            loop.iterationsCompleted,
            loop.objective?.decision?.at,
            loop.revisions?.config,
            summary,
            answers
          ])}
          read={(api) => api.agents(loop.id)}
        >
          {(report) => (
            <>
              {error === null ? null : (
                <p role="alert" className="text-xs break-words text-destructive">
                  {error}
                </p>
              )}
              <LoopAgentsReportView
                report={report}
                revision={revision}
                busy={sending || blocked !== null || target === null}
                onDismiss={(findingId, reason) => void dismiss(findingId, reason)}
              />
            </>
          )}
        </LoopReadSection>
      ) : null}
    </section>
  )
}
