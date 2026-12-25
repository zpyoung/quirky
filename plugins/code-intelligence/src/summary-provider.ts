import { answerBehavior } from './behavior-provider'
import { COMPARER, type BehaviorResult } from './behavior/behavior-contract'
import { digestOf } from './content-digest'
import { runningRequests } from './explorer/running-requests'
import { answerFlow, grantedIndex, projectOf, questionOf, type OpenIndex } from './flow-provider'
import type { FlowResult } from './flow/flow-contract'
import { cursorDigest } from './flow/pinned-answer'
import { lookUp, outdated } from './flow/pinned-index'
import type { IndexContext } from './refresh/index-context'
import type { IndexStore } from './store/index-store'
import { KeptAnswers } from './summary/kept-answers'
import {
  summaryInput,
  toolQuery,
  type SummaryInput,
  type SummaryResult,
  type ToolQuery
} from './summary/summary-contract'
import { behaviorPage, fitted, flowPage, type SummaryPage } from './summary/summary-text'

type Answered = Pick<FlowResult | BehaviorResult, 'status' | 'reason' | 'limits'>
type NoAnswer = { status: 'stale' | 'unavailable'; reason: string }

const keptAnswers = new WeakMap<IndexStore, KeptAnswers>()

function answersOf(store: IndexStore): KeptAnswers {
  const known = keptAnswers.get(store) ?? new KeptAnswers()
  keptAnswers.set(store, known)
  return known
}

function nextStep(reason: string): string {
  switch (reason) {
    case 'not_indexed':
    case 'generation_unavailable':
    case 'baseline_unavailable':
    case 'after_unavailable':
      return ' Ask for an index with refresh_index if you need this.'
    case 'workspace_changed':
      return ' Update the index with refresh_index if you need this.'
    default:
      return ''
  }
}

function without(
  ask: SummaryResult['ask'],
  { status, reason }: NoAnswer,
  generations: string[] = []
): SummaryResult {
  return {
    ask,
    status,
    reason,
    generations,
    text: `${ask}: ${status}, ${reason}.${nextStep(reason)} Go on without it otherwise.`,
    citations: [],
    shown: 0,
    total: 0,
    limits: [],
    cursor: null
  }
}

/** The first page of the tool itself, so a summary can't say or cite anything else. */
async function firstPage(
  { ask, query }: ToolQuery,
  context: IndexContext,
  open: OpenIndex
): Promise<{ answer: Answered; generations: string[]; asked: string[]; page: SummaryPage }> {
  // Whether the index is current was checked for this caller already.
  if (ask === 'compare_behavior') {
    const answer = await answerBehavior(context, open, { ...query, requireCurrent: false })
    const generations = [answer.before, answer.after].flatMap((side) => side?.id ?? [])
    return { answer, generations, asked: [ask, COMPARER], page: behaviorPage(answer) }
  }
  const answer = await answerFlow(ask, context, open, { ...query, requireCurrent: false })
  const generations = answer.generation ? [answer.generation.id] : []
  return { answer, generations, asked: [ask], page: flowPage(ask, answer) }
}

async function summaryOf(
  question: ToolQuery,
  maxBytes: number,
  context: IndexContext,
  open: OpenIndex
): Promise<SummaryResult> {
  const { ask, query } = question
  const { answer, generations, asked, page } = await firstPage(question, context, open)
  const { status, reason, limits } = answer
  if (status === 'stale' || status === 'unavailable') {
    return without(ask, { status, reason: reason ?? 'unknown' }, generations)
  }
  // The tool's own digest, so that it goes on where this text stops.
  const cursorOf = cursorDigest([...asked, ...generations], query)
  return {
    ask,
    status,
    ...(reason === undefined ? {} : { reason }),
    generations,
    limits,
    total: page.total,
    ...fitted(ask, page, maxBytes, (id) => `${cursorOf}.${id}`)
  }
}

export async function answerSummary(
  context: IndexContext,
  open: OpenIndex,
  { question, maxBytes, requestId, cancel }: SummaryInput
): Promise<SummaryResult> {
  const { projectKey, index } = questionOf(context, open)
  const asked = toolQuery(question)
  const { ask } = asked
  const caller = context.invocation!
  if (cancel && requestId !== undefined) {
    runningRequests.cancel(caller, requestId)
    return without(ask, { status: 'unavailable', reason: 'cancelled' })
  }
  const request = runningRequests.begin(caller, requestId)
  const signal = AbortSignal.any([
    request.signal,
    ...(open.budget?.signal ? [open.budget.signal] : [])
  ])
  const run = () =>
    summaryOf(asked, maxBytes, context, { ...open, budget: { ...open.budget, signal } })
  try {
    const views =
      asked.ask === 'compare_behavior'
        ? [asked.query.before, asked.query.after]
        : [asked.query.index]
    const found = views.flatMap((view) => lookUp(open.store, projectKey, view) ?? [])
    const newest = found.at(-1)
    if (!newest || found.length < views.length) {
      return await run()
    }
    const generations = found.map(({ record }) => record.id)
    const old = asked.query.requireCurrent ? await outdated(newest, index.status) : null
    if (old) {
      return without(ask, old, generations)
    }
    const key = digestOf([projectKey, generations, question, maxBytes])
    const answer = await answersOf(open.store).read(key, signal, run)
    // The answer may be from before the grant of this project or workspace ended.
    for (const { record } of found) {
      await index.confirm(record.source.workspaceId)
    }
    return answer && !signal.aborted
      ? answer
      : without(ask, { status: 'unavailable', reason: 'cancelled' }, generations)
  } finally {
    request.end()
  }
}

export async function provideSummary(
  context: IndexContext,
  raw: unknown,
  open: () => Promise<OpenIndex>
): Promise<SummaryResult> {
  projectOf(context)
  const input = summaryInput.safeParse(raw)
  if (!input.success) {
    throw new Error('invalid_argument')
  }
  return answerSummary(context, await grantedIndex(context, open), input.data)
}
