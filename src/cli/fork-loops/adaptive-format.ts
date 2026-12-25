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
  adaptiveStatusText
} from '../../shared/fork-loops/adaptive-loop-text'
import {
  adaptiveLoopView,
  hasUnknownGoal,
  type AdaptiveMeasureView
} from '../../shared/fork-loops/adaptive-loop-view'
import type { MetricBounds } from '../../shared/fork-loops/adaptive-objective'
import type {
  ObjectiveReading,
  ObservationValue
} from '../../shared/fork-loops/adaptive-observation'
import type { IterationDetail } from '../../shared/fork-loops/api'
import {
  LOOP_UNAVAILABLE_ACTION_TEXT,
  loopActionAvailability
} from '../../shared/fork-loops/loop-action-availability'
import type { PendingLoopDecision } from '../../shared/fork-loops/loop-owner-decision'
import type { LoopSnapshot } from '../../shared/fork-loops/loop-types'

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
  const why = explanation ? redactObjectiveExplanation(explanation).detail : ''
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
    ...formatDecision(loop, capabilities)
  ]
}

function formatValue(value: ObservationValue): string {
  const shown = redactObservationValue(value)
  switch (shown.kind) {
    case 'pass':
      return ADAPTIVE_CHECK_TEXT.pass
    case 'fail':
      return `${ADAPTIVE_CHECK_TEXT.fail}${shown.detail === undefined ? '' : `: ${shown.detail}`}`
    case 'reading':
      return `${shown.value} ${shown.unit}`
    case 'unknown':
      return `${ADAPTIVE_CHECK_TEXT.unknown}: ${shown.reason}`
  }
}

function formatIteration(iteration: IterationDetail): string[] {
  const { n, attempt, endReason, check, adaptive } = iteration
  const head = `#${n}.${attempt}  ${endReason}`
  if (!adaptive) {
    const outcome = check ? (check.pass ? 'check passed' : 'check failed') : 'no check'
    return [`${head}  ${outcome}`]
  }
  const { observations, decision } = adaptive
  const explanation = decision && redactObjectiveExplanation(decision.explanation)
  return [
    head,
    ...(observations.length === 0
      ? [`  Measured: ${NOT_RECORDED}`]
      : observations.map(
          ({ signalId, value }) => `  Measured: ${signalId}  ${formatValue(value)}`
        )),
    ...(adaptive.judgments ?? []).flatMap(({ outcome, criteria }) => [
      `  Rubric: ${outcome}`,
      ...criteria.map(({ name, status }) => `    ${status}  ${name}`)
    ]),
    `  Recommended: ${NOT_RECORDED}`,
    `  Did: ${explanation ? explanation.outcome : NOT_RECORDED}`,
    `  Why: ${explanation && explanation.detail !== '' ? explanation.detail : NOT_RECORDED}`
  ]
}

export function formatLoopIterations(iterations: readonly IterationDetail[]): string {
  return iterations.length === 0
    ? 'No iterations finished yet.'
    : iterations.flatMap(formatIteration).join('\n')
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
