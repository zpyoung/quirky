import { hasUnknownGoal } from '../../shared/fork-loops/adaptive-loop-view'
import type { AdaptiveLoopConfig } from '../../shared/fork-loops/adaptive-objective'
import { observedSignalName, rubricNames } from '../../shared/fork-loops/adaptive-signal-name'
import type { LoopAgentSessionView } from '../../shared/fork-loops/loop-agent-report'
import type { LoopAttempt } from '../../shared/fork-loops/loop-attempt'
import type { LoopAttemptReport } from '../../shared/fork-loops/loop-attempt-report'
import type {
  LoopBudgetAmount,
  LoopBudgetOperationView,
  LoopBudgetReport,
  LoopBudgetSummary,
  LoopNestedReport
} from '../../shared/fork-loops/loop-budget-report'
import { formatAgentTypeLabel } from '../../shared/agent-type-label'
import { isPluginAgentId, pluginAgentHarnessId } from '../../shared/plugins/plugin-agent-id'
import { formatMicros } from '../../shared/fork-loops/loop-dollars'
import type { LoopSnapshot } from '../../shared/fork-loops/loop-types'
import { LOOP_ATTEMPT_ACTION } from '../../shared/fork-loops/loop-attempt-action'
import {
  checkReasonText,
  loopReasonText,
  wordsOfCode
} from '../../shared/fork-loops/loop-reason-text'
import { pauseReasonText } from '../../shared/fork-loops/pause-reason-text'
import { formatRefusedWork } from '../../shared/fork-loops/refused-work'
import { formatAttemptAgent } from './attempt-agents'
import { textOfCode } from './newer-host-code'

const MS_PER_MINUTE = 60_000

export function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`
}

export function formatMinutes(ms: number): string {
  const minutes = ms / MS_PER_MINUTE
  return minutes > 0 && minutes < 1 ? `${Math.ceil(ms / 1000)}s` : `${Math.round(minutes)}m`
}

function formatSpent(
  amount: LoopBudgetAmount,
  format: (value: number) => string,
  empty: string
): string {
  if (amount.spent === null) {
    return amount.remainingIsUpperBound ? 'unknown' : empty
  }
  return `${amount.remainingIsUpperBound ? 'at least ' : ''}${format(amount.spent)}`
}

function formatAmount(
  label: string,
  amount: LoopBudgetAmount,
  format: (value: number) => string
): string {
  const parts = [
    `${label}: ${formatSpent(amount, format, 'nothing yet')}${amount.limit === null ? '' : ` of ${format(amount.limit)}`}`
  ]
  if (amount.held === null) {
    parts.push('held: unknown')
  } else if (amount.held > 0) {
    parts.push(`held: ${format(amount.held)}`)
  }
  if (amount.limit !== null) {
    parts.push(
      amount.remaining === null
        ? 'remaining: unknown'
        : `remaining: ${amount.remainingIsUpperBound ? 'at most ' : ''}${format(amount.remaining)}`
    )
  }
  return parts.join('  ')
}

function formatCount({ used, limit }: { used: number; limit: number | null }): string {
  return limit === null ? `${used}` : `${used}/${limit}`
}

const ENFORCED_WHEN: Record<LoopBudgetSummary['enforcement'][number]['when'], string> = {
  'before-dispatch': 'before work starts',
  'between-turns': 'between turns',
  'in-flight': 'while work runs'
}

const nameOfWork = (kind: string): string =>
  kind === 'nested-run' ? 'work in another agent' : kind

const nameOfAgent = (agent: string): string =>
  isPluginAgentId(agent) ? pluginAgentHarnessId(agent) : formatAgentTypeLabel(agent)

const STARTED_AS: Record<LoopNestedReport['agents'][string]['startedAs'], string> = {
  'pipeline-stage': 'pipeline stage',
  chat: 'chat',
  terminal: 'terminal'
}

function formatNestedWork({ working, unverified }: LoopNestedReport): string[] {
  return [
    ...(working > 0
      ? [
          `${plural(working, 'agent')} this loop started ${working === 1 ? 'is' : 'are'} still working. The cost so far is a minimum.`
        ]
      : []),
    ...(unverified > 0
      ? [
          `${plural(unverified, 'agent')} this loop started may still be running. Quirky couldn't check.`
        ]
      : []),
    "Agents that this loop's agents start through Quirky count too. Codex or Pi subagents, and programs an agent starts itself, don't. A time limit covers the loop's own turns only."
  ]
}

export function formatLoopBudgetLines(budget: LoopBudgetSummary): string[] {
  const { counts } = budget
  const unknown = counts.unavailable
  return [
    formatAmount('Cost', budget.costMicros, formatMicros),
    ...(unknown > 0 ? [`Cost unknown for ${plural(unknown, 'operation')}`] : []),
    ...(counts.partial > 0
      ? [`Cost only partly measured for ${plural(counts.partial, 'operation')}`]
      : []),
    ...(budget.assumedMicros > 0 ? [`Entered by hand: ${formatMicros(budget.assumedMicros)}`] : []),
    formatAmount('Active time', budget.activeMs, formatMinutes),
    ...(budget.externalWaitMs > 0
      ? [`Waiting, not counted: ${formatMinutes(budget.externalWaitMs)}`]
      : []),
    `Iterations started: ${formatCount(budget.iterations)}  Resets: ${formatCount(budget.resets)}  Running now: ${formatCount(budget.concurrency)}`,
    ...(budget.enforcement.length > 0
      ? [
          `Limits checked: ${budget.enforcement
            .map(({ limit, when }) => `${limit} ${ENFORCED_WHEN[when]}`)
            .join(', ')}`
        ]
      : []),
    ...budget.unmeasured.map(
      ({ operationId, kind, n }) =>
        `Needs an answer: usage of ${nameOfWork(kind)}${n === null ? '' : ` in iteration ${n}`} was not measured (${operationId})`
    )
  ]
}

function formatOperation(
  operation: LoopBudgetOperationView,
  nestedWork: LoopNestedReport | undefined
): string {
  const startedAgent = nestedWork?.agents[operation.operationId]
  const { n, attempt, costMicros, quality, activeMs, heldMicros, explanation } = operation
  const at = n === null ? '-' : attempt ? `#${n}.${attempt}` : `#${n}`
  const cost =
    operation.kind === 'check' || operation.kind === 'tool'
      ? 'no model cost'
      : costMicros === null
        ? quality === 'unavailable'
          ? 'cost unknown'
          : 'no cost'
        : `${quality === 'partial' ? 'at least ' : ''}${formatMicros(costMicros)} ${quality}`
  return [
    `  ${at}  ${nameOfWork(operation.kind)}  ${operation.state}  ${cost}`,
    ...(startedAgent
      ? [`${textOfCode(STARTED_AS, startedAgent.startedAs)}: ${nameOfAgent(startedAgent.agent)}`]
      : []),
    ...(heldMicros ? [`held ${formatMicros(heldMicros)}`] : []),
    activeMs === null ? 'time unknown' : formatMinutes(activeMs),
    ...(explanation ? [explanation] : [])
  ].join('  ')
}

export function formatLoopBudgetReport(report: LoopBudgetReport): string {
  return [
    ...formatLoopBudgetLines(report.summary),
    ...(report.nestedWork ? formatNestedWork(report.nestedWork) : []),
    ...(report.operations.length > 0 ? ['Work, newest first:'] : []),
    ...report.operations.map((operation) => formatOperation(operation, report.nestedWork)),
    ...(report.omittedOperations > 0
      ? [`  ${plural(report.omittedOperations, 'older operation')} not shown`]
      : []),
    ...(report.events.length > 0 ? ['Changes and refusals:'] : []),
    ...report.events.map(
      ({ at, kind, detail, by }) =>
        `  ${new Date(at).toISOString()}  ${kind}  ${kind === 'refused' ? formatRefusedWork(detail, nameOfWork) : detail}  (${by})`
    )
  ].join('\n')
}

function actionWords(action: string): string {
  const { pausedPrefix } = LOOP_ATTEMPT_ACTION
  return action.startsWith(pausedPrefix)
    ? `${pausedPrefix}${pauseReasonText(action.slice(pausedPrefix.length))}`
    : action
}

function formatAttempt(
  attempt: LoopAttempt,
  goal: { adaptive: AdaptiveLoopConfig; revision: string } | null,
  sessions: readonly LoopAgentSessionView[] | null
): string[] {
  const { n, claimed, verified, cost, evidence, disposition, actionTaken } = attempt
  const { measurement } = verified
  const adaptive = goal?.revision === attempt.scope.objectiveRevision ? goal.adaptive : undefined
  const seen = verified.observations
    .filter(({ source }) => source !== 'measure' || measurement === null)
    .map(({ id, outcome, summary }) => {
      const checkName = adaptive ? observedSignalName(adaptive, { signalId: id }) : null
      const nameOf = rubricNames(adaptive, { signalId: id })
      const detail = summary && checkReasonText(summary, loopReasonText, { nameOf, checkName })
      return `${checkName ?? id} ${outcome}${detail ? ` (${detail})` : ''}`
    })
  return [
    `#${n}.${attempt.attempt}  ${disposition}  ${cost.micros === null ? 'cost unknown' : `${cost.quality === 'partial' ? 'at least ' : ''}${formatMicros(cost.micros)}`}  ${attempt.time.activeMsUnknown ? 'time unknown' : formatMinutes(attempt.time.activeMs)}`,
    ...formatAttemptAgent(attempt.time.endedAt, sessions),
    ...(measurement ? [`  Measured: ${measurement.value} ${measurement.unit}`] : []),
    ...(seen.length > 0 ? [`  Verified: ${seen.join(', ')}`] : []),
    ...(claimed.approach ? [`  Agent says it tried: ${claimed.approach}`] : []),
    ...(claimed.hypothesis ? [`  Agent's reason: ${claimed.hypothesis}`] : []),
    ...(evidence.length > 0
      ? [`  Evidence: ${evidence.map(({ kind, ref }) => `${kind} ${ref}`).join(', ')}`]
      : []),
    `  Then: ${actionTaken === null ? 'nothing yet' : actionWords(actionTaken)}`
  ]
}

/** `loop` names the checks of its current goal; an earlier goal's keep their ids. */
export function formatLoopAttempts(
  { attempts, omitted, findings }: LoopAttemptReport,
  loop?: LoopSnapshot,
  sessions: readonly LoopAgentSessionView[] | null = null
): string {
  const adaptive = loop && !hasUnknownGoal(loop) ? loop.config.adaptive : undefined
  const revision = loop?.objective?.revision
  const goal = adaptive && revision !== undefined ? { adaptive, revision: String(revision) } : null
  if (attempts.length === 0 && omitted === 0) {
    return 'No attempts recorded.'
  }
  return [
    ...(omitted > 0 ? [`${plural(omitted, 'older attempt')} not shown`] : []),
    ...attempts.flatMap((attempt) => formatAttempt(attempt, goal, sessions)),
    ...(findings.length > 0 ? ['Signs to look at (the loop does not act on these):'] : []),
    ...findings.map(
      ({ signal, confidence, evidence }) =>
        `  ${wordsOfCode(signal)}  ${confidence} confidence  attempts ${evidence.attempts.map(({ n, attempt }) => `${n}.${attempt}`).join(', ')}`
    )
  ].join('\n')
}
