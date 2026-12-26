// What a lead reads back from a delegation: conflicts and missing reviews first, then each answer.

import type { DelegatedTaskKind } from '../../../shared/delegation/delegated-task'
import { clampUtf8TextPrefix } from '../../../shared/utf8-byte-limits'
import { reviewVerdict } from './delegated-task-brief'

export type TaskReport = {
  id: string
  kind: DelegatedTaskKind
  name: string
  state: 'running' | 'replied' | 'incomplete' | 'failed' | 'starting' | 'not-started'
  activity: string | null
  reply: string | null
  failure: string | null
  model: string | null
  costUsd: number | null
  seconds: number | null
  /** For a review: the edit task it assessed, or null for the workspace. */
  reviews: string | null
  /** The same model wrote what this review assessed. */
  sameModel: boolean
  /** How its model was routed, when routing ran. */
  routing?: string | null
  changed: { files: readonly string[]; patch: string | null } | null
  /** Quirky couldn't see its program end. */
  unproven: boolean
}

/** Leaves the whole text well inside one message of the bridge. */
const ANSWERS_BYTES = 40 * 1024

const KIND_NAMES: Record<DelegatedTaskKind, string> = {
  investigate: 'Investigate',
  review: 'Review',
  edit: 'Edit'
}

export function delegatedTaskName(kind: DelegatedTaskKind, title: string): string {
  return `${KIND_NAMES[kind]}: ${title}`
}

/** What to do about a review nobody did, so one agent alone stays useful and says so. */
export const ALONE_WITHOUT_REVIEW =
  'Carry on by yourself. If this left out an independent review, tell the person which one is missing and why.'

function costText(costUsd: number | null): string {
  return costUsd === null ? 'cost not measured' : `$${costUsd.toFixed(costUsd < 0.01 ? 4 : 2)}`
}

function stateLine(task: TaskReport): string {
  const { state, failure, activity, model, costUsd, seconds } = task
  const said = state === 'running' ? activity : failure
  const facts = [
    ...(model ? [model] : []),
    ...(seconds === null ? [] : [`${seconds} s`]),
    ...(state === 'not-started' || state === 'starting' ? [] : [costText(costUsd)])
  ]
  return `${state}${said ? `: ${said}` : ''}${facts.length > 0 ? ` (${facts.join(', ')})` : ''}`
}

export function delegationStatusText(id: string, tasks: readonly TaskReport[]): string {
  return [
    `Delegation ${id}:`,
    ...tasks.map(
      (task) =>
        `- ${task.name} [${task.id}] ${stateLine(task)}${task.routing ? ` ${task.routing}` : ''}`
    )
  ].join('\n')
}

function missingReview(task: TaskReport): string | null {
  if (task.kind !== 'review') {
    return null
  }
  if (task.state !== 'replied') {
    return `${task.name} is missing: ${task.failure ?? 'it never ran'}`
  }
  return reviewVerdict(task.reply ?? '') === null
    ? `${task.name} gave no verdict, so read it as comments and not as a review that passed.`
    : null
}

/** Reviews of one subject that disagree. */
function verdictConflicts(tasks: readonly TaskReport[]): string[] {
  const reviews = tasks.filter(({ kind, state }) => kind === 'review' && state === 'replied')
  return [...new Set(reviews.map((review) => review.reviews))].flatMap((subject) => {
    const names = (verdict: 'accept' | 'change'): string =>
      reviews
        .filter((each) => each.reviews === subject && reviewVerdict(each.reply ?? '') === verdict)
        .map(({ name }) => `“${name}”`)
        .join(', ')
    const [accept, change] = [names('accept'), names('change')]
    return accept && change
      ? [
          `The reviews of ${subject ?? 'the workspace'} disagree: ${accept} would accept it, ${change} would change it.`
        ]
      : []
  })
}

function answerText(task: TaskReport, bytes: number): string {
  const { reply, changed, sameModel, unproven, routing } = task
  const shown = clampUtf8TextPrefix(reply ?? '', bytes)
  return [
    `## ${task.name} [${task.id}]\n${stateLine(task)}`,
    ...(routing ? [routing] : []),
    ...(sameModel
      ? ['A separate session wrote this review, with the same model as the implementation.']
      : []),
    ...(shown === '' ? [] : [shown]),
    ...(shown.length < (reply ?? '').length
      ? ['(Cut here. The whole answer is on its card.)']
      : []),
    ...(changed?.patch === null ? ['It changed no files.'] : []),
    ...(changed?.patch
      ? [
          `Nothing is applied. Before you use it, delegate a review with "reviews": "${task.id}". To use it: git apply ${JSON.stringify(changed.patch)}`
        ]
      : []),
    ...(unproven ? ['Quirky could not confirm that its program ended.'] : [])
  ].join('\n\n')
}

function section(title: string, lines: readonly string[]): string[] {
  return lines.length === 0 ? [] : [`${title}\n${lines.map((line) => `- ${line}`).join('\n')}`]
}

export function delegationResultsText(
  id: string,
  tasks: readonly TaskReport[],
  { conflicts, declined }: { conflicts: readonly string[]; declined: boolean }
): string {
  const settle = [...conflicts, ...verdictConflicts(tasks)]
  const missing = tasks.flatMap((task) => missingReview(task) ?? [])
  const answered = tasks.filter(({ state }) => state === 'replied').length
  const bytes = Math.floor(ANSWERS_BYTES / Math.max(1, tasks.length))
  return [
    declined
      ? `Delegation ${id} never started: the person did not allow it.`
      : `Delegation ${id}: ${answered} of ${tasks.length} tasks answered. You stay responsible for what you use of them.`,
    ...section('Settle these conflicts before you combine anything:', settle),
    ...section('Missing reviews:', missing),
    ...(missing.length > 0 || answered < tasks.length ? [ALONE_WITHOUT_REVIEW] : []),
    ...tasks.map((task) => answerText(task, bytes))
  ].join('\n\n')
}
