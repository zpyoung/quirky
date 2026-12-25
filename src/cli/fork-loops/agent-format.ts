import type {
  AgentEligibilityNote,
  AgentIneligibleReason
} from '../../shared/fork-loops/loop-agent-eligibility'
import { LOOP_CHANGE_DETAIL_TEXT } from '../../shared/fork-loops/loop-agent-change-detail'
import { MAIN_MEMBER_ID, type LoopAgentStep } from '../../shared/fork-loops/loop-agent-plan'
import type {
  LoopAgentChangeOutcome,
  LoopAgentChangeView,
  LoopAgentMemberView,
  LoopAgentSessionView,
  LoopAgentsReport,
  LoopAgentsSummary,
  LoopCriticReviewView,
  LoopNextStep
} from '../../shared/fork-loops/loop-agent-report'
import { redactLoopAttemptText } from '../../shared/fork-loops/loop-attempt'
import type { LoopFinding } from '../../shared/fork-loops/loop-finding'
import type { LoopStrategySkip } from '../../shared/fork-loops/loop-strategy-decision'
import type { LoopSnapshot } from '../../shared/fork-loops/loop-types'
import { plural } from './budget-format'
import { textOfCode } from './newer-host-code'

type NameOf = (member: string) => string

const INELIGIBLE_TEXT = {
  'not-installed': 'not installed on the host',
  'install-unknown': "the host can't tell whether it is installed",
  'turned-off': 'turned off in Settings',
  'model-not-accepted': "it doesn't accept this model",
  'effort-not-accepted': "its model doesn't accept this effort",
  'more-permissions': 'it has more permissions than the agent the loop started with',
  'permissions-unknown':
    "its permissions can't be compared with those of the agent the loop started with",
  'cost-unmeasured': "its cost can't be measured, and this loop has a cost cap",
  'usage-limit': 'at its usage limit',
  'failed-to-start': "it didn't start; it is tried again after a person resumes the loop"
} as const satisfies Record<AgentIneligibleReason, string>

const NOTE_TEXT = {
  'model-not-confirmed': "its model hasn't been confirmed yet"
} as const satisfies Record<AgentEligibilityNote, string>

const SKIP_TEXT = {
  ...INELIGIBLE_TEXT,
  level: 'the exploration level leaves it out',
  'already-tried': 'already tried since the last improvement',
  'always-fresh': 'every iteration starts a new session anyway',
  'reset-limit': 'no resets are left',
  'allowance-too-small': 'too few iterations are left'
} as const satisfies Record<LoopStrategySkip['reason'], string>

const STEP_TEXT = {
  reset: 'a new session',
  'new-approach': 'a new approach',
  rotate: 'another agent'
} as const satisfies Record<LoopAgentStep, string>

const TRIGGER_TEXT = {
  stalled: 'progress stalled',
  'low-value': 'recent retries gained nothing',
  scheduled: 'the fixed rotation',
  settings: 'the settings changed'
} as const satisfies Record<LoopAgentChangeView['trigger']['kind'], string>

const OUTCOME_TEXT = {
  improved: 'improved',
  'none-yet': 'no improvement yet',
  'no-improvement': 'no improvement in 3 iterations',
  'not-measured': 'not measured'
} as const satisfies Record<LoopAgentChangeOutcome, string>

const CHANGE_STATE_TEXT = {
  launching: 'starting',
  launched: 'started, not working yet',
  releasing: 'closing the old agent',
  blocked: 'waits, because the old agent may still run',
  done: 'done',
  failed: 'failed',
  abandoned: 'given up',
  skipped: 'skipped'
} as const satisfies Record<LoopAgentChangeView['state'], string>

const SESSION_STATE_TEXT = {
  starting: 'starting',
  active: 'working',
  releasing: 'closing',
  released: 'ended',
  failed: 'failed to start',
  lost: 'not seen to end'
} as const satisfies Record<LoopAgentSessionView['state'], string>

const DETAIL_TEXT: Readonly<Record<string, string>> = {
  ...LOOP_CHANGE_DETAIL_TEXT,
  'tab-left-open': 'Its tab was left open.',
  relaunched: 'It was started again.'
}

const WAITING_TEXT = {
  start: 'it is starting',
  person: 'it needs an answer in its tab before it can start',
  'old-agent': 'the old agent is closing'
} as const satisfies Record<NonNullable<LoopAgentsSummary['changing']>['waitingFor'], string>

const PAUSE_CAUSE_TEXT = {
  'changes-used-up': 'no changes are left',
  'approaches-tried': 'everything it may do was tried',
  'no-eligible-agent': 'none of the other agents can take over'
} as const satisfies Record<Extract<LoopNextStep, { kind: 'pause' }>['detail'], string>

const ROTATION_ENDED_TEXT = {
  'changes-used-up': 'no changes are left',
  'reset-limit': 'no resets are left'
} as const satisfies Record<Extract<LoopNextStep, { kind: 'rotation-ended' }>['reason'], string>

/** A failed start stores what the launch printed, which can hold anything. */
function detailText(detail: string | null): string[] {
  const text = detail === null ? null : (DETAIL_TEXT[detail] ?? redactLoopAttemptText(detail))
  return text === null ? [] : [text]
}

function memberName(member: string, agent: string | undefined): string {
  return agent === undefined ? member : `${agent} (${member})`
}

function stepText(step: LoopAgentStep, to: string, nameOf: NameOf): string {
  return step === 'rotate' ? `${nameOf(to)} takes over` : textOfCode(STEP_TEXT, step)
}

function whenText(cause: 'scheduled' | 'if-stalled', iterations: number): string {
  if (iterations === 0) {
    return 'before the next iteration'
  }
  const count = `${iterations} more iteration${iterations === 1 ? '' : 's'}`
  return cause === 'scheduled'
    ? `after ${count}`
    : `if ${count} ${iterations === 1 ? 'brings' : 'bring'} no improvement`
}

function nextStepText(next: LoopNextStep, nameOf: NameOf): string {
  switch (next.kind) {
    case 'scheduled':
    case 'if-stalled':
      return `${stepText(next.step, next.to, nameOf)} ${whenText(next.kind, next.afterIterations)}`
    case 'pause':
      return `the loop pauses ${whenText(next.cause, next.afterIterations)}, because ${textOfCode(PAUSE_CAUSE_TEXT, next.detail)}`
    case 'rotation-ended':
      return `the same agent goes on, because ${textOfCode(ROTATION_ENDED_TEXT, next.reason)}`
    case 'review':
      return 'the critic reviews the work once the checks pass'
    default:
      return 'something this version of Quirky does not know'
  }
}

/** A terminal agent doesn't say which model it runs, so this is only what was asked for. */
function requestedModel(model: string | null): string {
  return model === null ? 'default model' : `${model} requested`
}

function formatSummary(
  label: string,
  { builder, changing, next }: LoopAgentsSummary,
  nameOf: NameOf
): string {
  const { agent, model, sinceIteration } = builder
  const parts = [
    `${label}: ${agent} (${requestedModel(model)})${sinceIteration === null ? '' : `, since iteration ${sinceIteration}`}.`,
    ...(changing
      ? [
          `Changing: ${stepText(changing.step, changing.to, nameOf)}; ${textOfCode(WAITING_TEXT, changing.waitingFor)}.`
        ]
      : []),
    ...(next ? [`Next: ${nextStepText(next, nameOf)}.`] : [])
  ]
  return parts.join(' ')
}

/** Who works on the loop and what comes next; nothing for a loop without an agent plan. */
export function formatWorkingAgent({ id, agent, agents, config, state }: LoopSnapshot): string[] {
  if (!agents) {
    return []
  }
  const nameOf: NameOf = (member) =>
    memberName(
      member,
      member === MAIN_MEMBER_ID
        ? agent
        : config.agents?.pool.find((other) => other.id === member)?.agent
    )
  const isEnded = state === 'completed' || state === 'stopped'
  const label = isEnded ? 'Last agent' : state === 'paused' ? 'Current agent' : 'Working now'
  return [
    formatSummary(label, isEnded ? { ...agents, next: null } : agents, nameOf),
    ...(agents.openFindings > 0
      ? [`The critic has ${plural(agents.openFindings, 'open finding')}: quirky loop agents ${id}`]
      : [])
  ]
}

function formatMember({
  id,
  agent,
  model,
  effort,
  permission,
  eligibility
}: LoopAgentMemberView): string {
  const binding = [
    model ?? 'default model',
    ...(effort === null ? [] : [`${effort} effort`]),
    ...(permission === null ? [] : [`${permission} permissions`])
  ].join(', ')
  const standing = eligibility.eligible
    ? ['ready', ...eligibility.notes.map((note) => textOfCode(NOTE_TEXT, note))].join(', but ')
    : `can't take over: ${eligibility.reasons.map((reason) => textOfCode(INELIGIBLE_TEXT, reason)).join('; ')}`
  return `  ${memberName(id, agent)}  ${binding}  ${standing}`
}

function formatSkip({ step, member, reason }: LoopStrategySkip, nameOf: NameOf): string {
  const option = member === undefined ? textOfCode(STEP_TEXT, step) : nameOf(member)
  return `    Passed over ${option}: ${textOfCode(SKIP_TEXT, reason)}`
}

function formatChange(change: LoopAgentChangeView, nameOf: NameOf): string[] {
  const { step, from, to, trigger, state, outcome, afterIteration } = change
  const what =
    step === 'rotate' ? `${nameOf(from)} to ${nameOf(to)}` : `${STEP_TEXT[step]} for ${nameOf(to)}`
  const rests = trigger.attempts.map(({ n, attempt }) => `${n}.${attempt}`).join(', ')
  const result =
    outcome === null
      ? textOfCode(CHANGE_STATE_TEXT, state)
      : `result: ${textOfCode(OUTCOME_TEXT, outcome)}`
  return [
    `  After iteration ${afterIteration}: ${what}  ${result}`,
    `    Because: ${textOfCode(TRIGGER_TEXT, trigger.kind)}${rests === '' ? '' : ` in attempts ${rests}`}`,
    ...detailText(change.detail).map((detail) => `    ${detail}`),
    ...change.skipped.map((skip) => formatSkip(skip, nameOf))
  ]
}

function formatSession({ seq, member, agent, model, state, detail }: LoopAgentSessionView): string {
  return [
    `  ${seq}`,
    memberName(member, agent),
    requestedModel(model),
    textOfCode(SESSION_STATE_TEXT, state),
    ...detailText(detail)
  ].join('  ')
}

const REVIEW_TEXT = {
  clear: 'no objections',
  objected: 'objections',
  unknown: 'no usable answer'
} as const satisfies Record<LoopCriticReviewView['result'], string>

function formatReview({
  review,
  n,
  result,
  reason,
  critic,
  unsupported
}: LoopCriticReviewView): string {
  const because = redactLoopAttemptText(reason)
  return [
    `  Review ${review} after iteration ${n}: ${textOfCode(REVIEW_TEXT, result)}${because === null ? '' : ` (${because})`}`,
    `by ${critic.agent}, ${critic.model}${critic.reportedModel === null ? ' requested' : ` requested, ${critic.reportedModel} used`}`,
    ...(unsupported.length > 0
      ? [`${plural(unsupported.length, 'objection')} without a real quote, not counted`]
      : [])
  ].join('  ')
}

function closedText({ state, closed }: LoopFinding): string {
  if (!closed) {
    return state
  }
  const { by } = closed
  return 'review' in by ? `${state} in review ${by.review}` : `dismissed by a person: ${by.reason}`
}

function formatFinding(finding: LoopFinding, loopId: string): string[] {
  const { id, claim, artifact, quote, raised, state } = finding
  return [
    `  ${id}  ${closedText(finding)}  ${claim}`,
    `    In ${artifact}: ${JSON.stringify(quote)}, after iteration ${raised.n}`,
    ...(state === 'open'
      ? [`    Dismiss it: quirky loop dismiss-finding ${loopId} ${id} --reason "<why>"`]
      : [])
  ]
}

function section<T>(title: string, rows: readonly T[], format: (row: T) => string[]): string[] {
  return rows.length === 0 ? [] : [title, ...rows.flatMap(format)]
}

/** Who works on a loop, why, who else may, and what the critic found. */
export function formatLoopAgents(report: LoopAgentsReport, loopId: string): string {
  const { plan, summary, members, sessions, changes, reviews, findings } = report
  const nameOf: NameOf = (member) =>
    memberName(
      member,
      [...members, ...sessions.map((session) => ({ ...session, id: session.member }))].find(
        ({ id }) => id === member
      )?.agent
    )
  const { critic, rotateEvery } = plan
  const openFirst = [...findings].sort(
    (left, right) => Number(right.state === 'open') - Number(left.state === 'open')
  )
  return [
    formatSummary('Current agent', summary, nameOf),
    `Exploration: ${summary.level}  Changes: ${summary.changesUsed} of ${summary.maxChanges} used${rotateEvery === undefined ? '' : `  Agents take turns every ${plural(rotateEvery, 'iteration')}`}`,
    ...section('Agents, in the order they are used:', members, (member) => [formatMember(member)]),
    ...(critic
      ? [
          `Critic: ${critic.agent}, ${critic.model}. Reads ${critic.artifacts.map(({ id }) => id).join(', ')}. The loop pauses after ${plural(critic.maxRounds, 'review')} with objections.`
        ]
      : []),
    ...section('Findings:', openFirst, (finding) => formatFinding(finding, loopId)),
    ...section('Changes:', changes, (change) => formatChange(change, nameOf)),
    ...section('Reviews:', reviews, (review) => [formatReview(review)]),
    ...section('Sessions:', sessions, (session) => [formatSession(session)])
  ].join('\n')
}
