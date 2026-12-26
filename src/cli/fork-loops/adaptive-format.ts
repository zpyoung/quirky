import {
  redactObjectiveExplanation,
  redactObservationValue
} from '../../shared/fork-loops/adaptive-iteration-detail'
import type { LoopObjectiveDraft } from '../../shared/fork-loops/adaptive-loop-api'
import {
  ADAPTIVE_CHECK_TEXT,
  ADAPTIVE_NEXT_STEP_TEXT,
  ADAPTIVE_PROGRESS_TEXT,
  ADAPTIVE_UNKNOWN_GOAL_TEXT,
  adaptiveStatusText,
  recommendationText
} from '../../shared/fork-loops/adaptive-loop-text'
import {
  adaptiveLoopView,
  hasUnknownGoal,
  type AdaptiveMeasureView
} from '../../shared/fork-loops/adaptive-loop-view'
import type { AdaptiveLoopConfig, MetricBounds } from '../../shared/fork-loops/adaptive-objective'
import type {
  ObjectiveReading,
  ObservationValue
} from '../../shared/fork-loops/adaptive-observation'
import {
  currentReason,
  iterationReason,
  observedSignalName,
  rubricNames
} from '../../shared/fork-loops/adaptive-signal-name'
import { VERSION_COMPARISON_TEXT } from '../../shared/fork-loops/adaptive-version-comparison'
import type { IterationDetail } from '../../shared/fork-loops/api'
import { LOOPS_BUDGET_RUNTIME_CAPABILITY } from '../../shared/fork-loops/capability'
import {
  LOOP_UNAVAILABLE_ACTION_TEXT,
  loopActionAvailability
} from '../../shared/fork-loops/loop-action-availability'
import type { LoopAgentSessionView } from '../../shared/fork-loops/loop-agent-report'
import type { PendingLoopDecision } from '../../shared/fork-loops/loop-owner-decision'
import { resultQuestionText } from '../../shared/fork-loops/loop-result-text'
import type { LoopSnapshot } from '../../shared/fork-loops/loop-types'
import {
  checkReasonText,
  loopReasonText,
  wordsOfCode,
  type ReasonNameOf
} from '../../shared/fork-loops/loop-reason-text'
import { formatAttemptAgent } from './attempt-agents'
import { formatRubricJudgment } from './rubric-format'

const NOT_RECORDED = 'Not recorded'

function formatReading(reading: ObjectiveReading | null): string {
  return reading ? `${reading.value} ${reading.unit}` : 'No reading'
}

function formatBounds({ min, max }: MetricBounds): string {
  return min === undefined
    ? `at most ${max}`
    : max === undefined
      ? `at least ${min}`
      : `${min} to ${max}`
}

function formatMeasure(measure: AdaptiveMeasureView): string[] {
  const { baseline, current, best, target, healthy, unit } = measure
  return [
    `Baseline: ${formatReading(baseline)}  Now: ${formatReading(current)}  Best: ${formatReading(best)}`,
    ...(target === null ? [] : [`Target: ${target} ${unit}`]),
    ...(healthy === null ? [] : [`Healthy: ${formatBounds(healthy)} ${unit}`])
  ]
}

export function formatDecisionPreview({ reason, preview }: PendingLoopDecision): string[] {
  const { files, moreFiles, keeps, cannotUndo } = preview
  return [
    `  ${reason}`,
    ...files.map(({ path, change }) => `  ${change}  ${path}`),
    ...(moreFiles > 0 ? [`  ${moreFiles} more not listed`] : []),
    ...(keeps.length > 0 ? [`  Keeps: ${keeps.join(', ')}`] : []),
    ...(cannotUndo.length > 0 ? [`  Can't undo: ${cannotUndo.join(', ')}`] : [])
  ]
}

/** Prints a command only when this host would accept it, and otherwise the shared reason. */
function formatDecision(loop: LoopSnapshot, capabilities: readonly string[]): string[] {
  const pending = loop.ownerDecisions?.pending
  if (!pending) {
    return []
  }
  const command = `quirky loop decide ${loop.id} --decision ${pending.id}`
  const context = { loop, capabilities, contact: 'live' as const }
  const decline = loopActionAvailability('decline-decision', context)
  const approve = loopActionAvailability('approve-decision', context)
  return [
    `Decision needed: ${pending.title}`,
    ...formatDecisionPreview(pending),
    ...(decline.available
      ? [`  Keep things as they are: ${command} --decline`]
      : [`  ${LOOP_UNAVAILABLE_ACTION_TEXT[decline.reason]}`]),
    ...(approve.available
      ? [`  Approve: ${command} --approve`]
      : decline.available
        ? [`  Can't approve: ${LOOP_UNAVAILABLE_ACTION_TEXT[approve.reason]}`]
        : [])
  ]
}

/** The command that answers for usage nobody measured. The loop's budget lines name every operation. */
function formatAcceptUsage(
  { id, budget, config }: LoopSnapshot,
  capabilities: readonly string[]
): string {
  if (!capabilities.includes(LOOPS_BUDGET_RUNTIME_CAPABILITY)) {
    return `  ${LOOP_UNAVAILABLE_ACTION_TEXT['host-too-old']}`
  }
  const { maxCostUsd, maxActiveMinutes } = config.caps
  return [
    `  quirky loop accept-usage ${id}`,
    `--operation ${budget?.unmeasured[0]?.operationId ?? '<operationId>'}`,
    ...(maxCostUsd === undefined ? [] : ['--assume-cost <usd>']),
    ...(maxActiveMinutes === undefined ? [] : ['--assume-minutes <n>'])
  ].join(' ')
}

/** What `loop show` adds for a loop with a goal; nothing for a Standard loop. */
export function formatAdaptiveLines(
  loop: LoopSnapshot,
  capabilities: readonly string[],
  now: number = Date.now()
): string[] {
  if (hasUnknownGoal(loop)) {
    return [ADAPTIVE_UNKNOWN_GOAL_TEXT, ...formatDecision(loop, capabilities)]
  }
  const view = adaptiveLoopView(loop, now)
  if (!view) {
    return []
  }
  const explanation = view.evidenceIsCurrent ? loop.objective?.decision?.explanation : undefined
  const { adaptive } = loop.config
  const why =
    adaptive && explanation
      ? currentReason(adaptive, redactObjectiveExplanation(explanation), loopReasonText)
      : ''
  const { next } = view
  return [
    `Goal: ${view.kind}  Result: ${adaptiveStatusText(view)}`,
    ...(view.evidenceIsCurrent ? [] : ['Quirky has no evidence for this goal yet.']),
    ...(view.measure ? formatMeasure(view.measure) : []),
    ...view.checks.map(
      ({ label, kind, required, result }) =>
        `  ${ADAPTIVE_CHECK_TEXT[result]}: ${label}${kind === 'constraint' ? ' (constraint)' : required ? '' : ' (optional)'}`
    ),
    ...(view.progress === null
      ? []
      : [`Since the last result: ${ADAPTIVE_PROGRESS_TEXT[view.progress]}`]),
    ...(why === '' ? [] : [`Why: ${why}`]),
    `Next: ${ADAPTIVE_NEXT_STEP_TEXT[next.code]}${next.at === undefined ? '' : ` (${new Date(next.at).toISOString()})`}`,
    ...(next.code === 'accept-usage' ? [formatAcceptUsage(loop, capabilities)] : []),
    ...(loop.resultQuestion
      ? [
          resultQuestionText(loop.resultQuestion),
          `  See the results: quirky loop checkpoints ${loop.id}`
        ]
      : []),
    ...formatDecision(loop, capabilities)
  ]
}

/** `names` say what a rubric's ids and the check itself are called, where that is known. */
export function formatValue(
  value: ObservationValue,
  names: { nameOf: ReasonNameOf; checkName: string | null } = {
    nameOf: () => null,
    checkName: null
  }
): string {
  const shown = redactObservationValue(value)
  const withReason = (result: 'fail' | 'unknown', text: string | undefined): string => {
    const reason = text === undefined ? null : checkReasonText(text, loopReasonText, names)
    return `${ADAPTIVE_CHECK_TEXT[result]}${reason === null ? '' : `: ${reason}`}`
  }
  switch (shown.kind) {
    case 'pass':
      return ADAPTIVE_CHECK_TEXT.pass
    case 'fail':
      return withReason('fail', shown.detail)
    case 'reading':
      return `${shown.value} ${shown.unit}`
    case 'comparison':
      return VERSION_COMPARISON_TEXT[shown.result]
    case 'unknown':
      return withReason('unknown', shown.reason)
  }
}

const UNNAMED_CHECK = 'A check from an earlier goal'

function formatIteration(
  iteration: IterationDetail,
  goal: AdaptiveLoopConfig | undefined,
  goalRevision: number | undefined,
  sessions: readonly LoopAgentSessionView[] | null
): string[] {
  const { n, attempt, endReason, endedAt, check, adaptive } = iteration
  const head = `#${n}.${attempt}  ${endReason}`
  if (!adaptive) {
    const outcome = check ? (check.pass ? 'check passed' : 'check failed') : 'no check'
    return [`${head}  ${outcome}`]
  }
  const { observations, decision } = adaptive
  const explanation = decision && redactObjectiveExplanation(decision.explanation)
  const reason = explanation
    ? iterationReason(goal, explanation, adaptive, goalRevision, loopReasonText)
    : ''
  return [
    head,
    ...formatAttemptAgent(endedAt, sessions),
    ...(observations.length === 0
      ? [`  Measured: ${NOT_RECORDED}`]
      : observations.map((observation) => {
          const { signalId, objectiveRevision, value } = observation
          const checkName = observedSignalName(goal, observation)
          const nameOf = rubricNames(objectiveRevision === goalRevision ? goal : undefined, {
            signalId,
            judgments: adaptive.judgments
          })
          return `  Measured: ${checkName ?? UNNAMED_CHECK}  ${formatValue(value, { nameOf, checkName })}`
        })),
    ...(adaptive.judgments ?? []).flatMap((judgment) => formatRubricJudgment(judgment, goal)),
    `  Recommended: ${adaptive.recommendation ? recommendationText(adaptive.recommendation) : NOT_RECORDED}`,
    `  Did: ${explanation ? wordsOfCode(explanation.outcome) : NOT_RECORDED}`,
    `  Why: ${reason === '' ? NOT_RECORDED : reason}`
  ]
}

/** `goal` names what was measured, and is absent when the loop no longer has one to read. */
export function formatLoopIterations(
  iterations: readonly IterationDetail[],
  goal?: AdaptiveLoopConfig,
  goalRevision?: number,
  sessions: readonly LoopAgentSessionView[] | null = null
): string {
  return iterations.length === 0
    ? 'No iterations finished yet.'
    : iterations
        .flatMap((iteration) => formatIteration(iteration, goal, goalRevision, sessions))
        .join('\n')
}

const DRAFT_FAILURE_TEXT: Record<Extract<LoopObjectiveDraft, { ok: false }>['reason'], string> = {
  'evaluator-unavailable': 'The host has no model it can ask for a suggestion.',
  'evaluator-failed': 'The model call did not finish.',
  'unusable-reply': 'The model did not answer with settings Quirky can use.'
}

export function formatObjectiveDraft(draft: LoopObjectiveDraft, agent: string): string {
  if (!draft.ok) {
    return `Could not suggest settings. ${DRAFT_FAILURE_TEXT[draft.reason]}`
  }
  const { maxIterations, maxActiveMinutes, maxCostUsd } = draft.caps
  const limits = [
    ...(maxIterations === undefined ? [] : [`--max-iterations ${maxIterations}`]),
    ...(maxActiveMinutes === undefined ? [] : [`--max-minutes ${maxActiveMinutes}`]),
    ...(maxCostUsd === undefined ? [] : [`--max-cost ${maxCostUsd}`])
  ]
  return [
    'Suggested goal. Nothing has started, and no command in it has run. Read the commands first.',
    JSON.stringify(draft.adaptive, null, 2),
    ...(draft.notSuggested.length > 0 ? [`Not suggested: ${draft.notSuggested.join(', ')}`] : []),
    'To use it, save the JSON as goal.json, then run:',
    `  ${['quirky loop create', `--agent ${agent}`, '--prompt "<your prompt>"', '--objective-file goal.json', ...limits].join(' ')}`
  ].join('\n')
}
