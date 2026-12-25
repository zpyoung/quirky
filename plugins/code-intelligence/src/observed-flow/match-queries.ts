import { FlowBudget } from '../flow/flow-budget'
import type { FlowInput } from '../flow/flow-contract'
import { walkFlow } from '../flow/flow-queries'
import { IndexedModules } from '../flow/indexed-modules'
import { answerPinned, pageOf, type AnswerSource } from '../flow/pinned-answer'
import type { PinnedIndex } from '../flow/pinned-index'
import type { ObservedRun, Observations } from '../observation/observations'
import type { RunBinding } from '../observation/run-binding'
import type { IndexContext } from '../refresh/index-context'
import { THIS_HOST } from '../refresh/index-request'
import type { SourceIdentity } from '../store/index-generation'
import {
  MATCHER,
  MATCH_LIMITS,
  type MatchAnswer,
  type MatchInput,
  type MatchedSpan,
  type MatchResult,
  type ObservedStep
} from './match-contract'
import { observedSteps, spanCoverage } from './match-coverage'
import { readEvidenceFiles } from './run-evidence-files'
import { orderOf } from './span-order'
import { PlaceFinder, type SpanPlaces } from './span-places'
import { attemptsAndFailures } from './step-attempts'
import { matchSteps } from './step-matching'

/** What the parts of an answer may take of the 64 KiB a scoped request may return. */
const PAGE_BYTES = 28 * 1024
const ATTEMPT_BYTES = 9 * 1024
const FAILURE_BYTES = 5 * 1024
const STREAM_BYTES = 6 * 1024
const EXPORTS_SHOWN = 10

const matcher = MATCHER

type MatchSource = AnswerSource & { context: IndexContext; observations: Observations }

type Whole = Omit<
  MatchAnswer,
  'matcher' | 'generation' | 'workspace' | 'steps' | 'spans' | 'cursor'
> & { rows: ({ id: string; step: ObservedStep } | { id: string; span: MatchedSpan })[] }

/** Why an index can't stand for the build a run recorded, or null when it does. */
export function buildRefusal(
  source: SourceIdentity,
  { workspaceId, build }: RunBinding
): string | null {
  if (source.workspaceId !== workspaceId) {
    return 'another_workspace'
  }
  if (build.kind === 'manifest') {
    return source.manifestDigest === build.digest ? null : 'build_mismatch'
  }
  if (source.tree === 'working' || source.tree === 'pinned') {
    // Changes that nobody committed belong to no commit, and a pinned tree names none.
    return 'build_not_proven'
  }
  const commit = source.tree === 'head' ? source.headCommit : source.baseCommit
  return commit === build.digest ? null : 'build_mismatch'
}

/** The first rows that fit, but at least one. */
function fitting<One>(rows: readonly One[], room: number): One[] {
  let size = 0
  const end = rows.findIndex((row, at) => {
    size += Buffer.byteLength(JSON.stringify(row))
    return size > room && at > 0
  })
  return end === -1 ? [...rows] : rows.slice(0, end)
}

const outcomeOf = ({ status, durationMicros }: ObservedRun['spans'][number]) =>
  status === 'unset' || typeof durationMicros !== 'number'
    ? 'unknown'
    : status === 'ok'
      ? 'reported_ok'
      : 'reported_error'

async function matchRun(
  projectKey: string,
  input: MatchInput,
  run: ObservedRun,
  { partition, record }: PinnedIndex,
  { context, store, budget: options }: MatchSource
): Promise<Whole> {
  const { workspaceId } = run.binding
  const files = await readEvidenceFiles(context, projectKey, workspaceId, input.files, run)
  const budget = new FlowBudget(options)
  const modules = new IndexedModules(store, partition, budget)
  const flow = await walkFlow('trace_flow', input, record, modules, budget)
  const finder = new PlaceFinder(projectKey, store, partition, modules, files, budget)
  const places = new Map<string, SpanPlaces>()
  for (const span of run.spans) {
    await budget.breathe()
    places.set(span.id, finder.of(span))
  }
  const matches = matchSteps(run.spans, places, flow.steps)
  const order = orderOf(run.spans, run.repeatedStreams)
  const spans = run.spans.map((span): MatchedSpan => {
    const { id, trace, parent, links, stream, sequence, durationMicros, operation } = span
    const { startedAfter, gaps } = order.get(id)!
    return {
      id,
      trace,
      parent,
      links,
      stream,
      sequence,
      durationMicros,
      operation,
      outcome: outcomeOf(span),
      gaps: [...span.gaps, ...span.coverage.missing, ...gaps],
      match: matches.get(id)!,
      startedAfter
    }
  })
  const { whole, ...ofSpans } = spanCoverage(run, spans)
  const observed = observedSteps(flow.steps, spans, files, run.manifests)
  const { attempts, failures } = attemptsAndFailures(spans)
  const shown = {
    attempts: fitting(attempts, ATTEMPT_BYTES),
    failures: fitting(failures, FAILURE_BYTES),
    streams: fitting(run.summary.streams, STREAM_BYTES)
  }
  const { limits, omitted, evidence, surfaces, ownership } = flow
  // The walk copied its limits before the spans were looked up.
  const reached = [...new Set([...limits, ...budget.limits])].sort()
  const exports = run.summary.imports.map(({ exportDigest }) => exportDigest)
  const complete =
    whole &&
    run.unread === 0 &&
    reached.length === 0 &&
    typeof observed.coverage.instrumented === 'number' &&
    spans.every(({ gaps }) => gaps.length === 0)
  const empty =
    flow.steps.length === 0
      ? (flow.reason ?? 'no_steps')
      : spans.length === 0
        ? 'no_spans'
        : undefined
  return {
    status: empty ? 'empty' : complete ? 'ok' : 'partial',
    ...(empty ? { reason: empty } : {}),
    run: {
      approvalId: run.approvalId,
      binding: run.binding,
      provenance: {
        basis: 'imported',
        host: THIS_HOST,
        exports: exports.slice(0, EXPORTS_SHOWN),
        exportsOmitted: Math.max(0, exports.length - EXPORTS_SHOWN)
      },
      pipelineAttempt: run.pipelineAttempt && { ...run.pipelineAttempt, basis: 'declared' }
    },
    rows: [
      ...observed.steps.map((step) => ({ id: step.id, step })),
      ...spans.map((span) => ({ id: span.id, span }))
    ],
    total: { steps: flow.steps.length, spans: spans.length },
    attempts: shown.attempts,
    failures: shown.failures,
    coverage: {
      ...ofSpans,
      steps: observed.coverage,
      streams: shown.streams,
      omittedStreams: run.summary.omittedStreams + run.summary.streams.length - shown.streams.length
    },
    files: files.used,
    limits: run.unread > 0 ? [...reached, 'spans'] : reached,
    omitted: {
      spans: run.unread,
      attempts: attempts.length - shown.attempts.length,
      failures: failures.length - shown.failures.length
    },
    flow: { omitted, evidence, surfaces, ownership },
    absence: 'not_established',
    checkOutcomes: 'unavailable'
  }
}

/** One page of the spans of one run beside the steps of one flow. Nothing of it is kept. */
export async function matchObservations(
  projectKey: string,
  input: MatchInput,
  source: MatchSource
): Promise<MatchResult> {
  const { observations } = source
  const { approvalId, trace } = input
  const asked = observations.readable(projectKey, approvalId)
  if (typeof asked === 'string') {
    return { matcher, status: 'unavailable', reason: asked }
  }
  // An import between two pages would shift the rows, so a cursor belongs to one revision.
  const query: Pick<FlowInput, 'index' | 'requireCurrent' | 'cursor'> & { revision: number } = {
    ...input,
    revision: asked.revision
  }
  const answered = await answerPinned(
    'match_observations',
    projectKey,
    query,
    source,
    async (found): Promise<{ refused: string } | Whole> => {
      const refused = buildRefusal(found.record.source, asked.binding)
      if (refused) {
        return { refused }
      }
      const run = observations.run(projectKey, approvalId, trace, MATCH_LIMITS.spans)
      return typeof run === 'string'
        ? { refused: run }
        : matchRun(projectKey, input, run, found, source)
    }
  )
  // The owner can erase the run while the answer is put together, and nothing of it may be shown then.
  const now = observations.readable(projectKey, approvalId)
  if (typeof now === 'string') {
    return { matcher, status: 'unavailable', reason: now }
  }
  if ('reason' in answered) {
    return { matcher, ...answered }
  }
  const { whole, generation, page, last } = answered
  if ('refused' in whole) {
    return { matcher, status: 'stale', reason: whole.refused, generation }
  }
  if (now.revision !== asked.revision) {
    return { matcher, status: 'stale', reason: 'spans_changed', generation }
  }
  const { rows, ...rest } = whole
  const shown = pageOf(rows, last, PAGE_BYTES)
  if (!shown) {
    return { matcher, status: 'stale', reason: 'answer_changed', generation }
  }
  return {
    matcher,
    ...rest,
    generation,
    workspace:
      generation.source.tree === 'base'
        ? 'base_commit'
        : input.requireCurrent && generation.source.tree !== 'pinned'
          ? 'current'
          : 'not_checked',
    steps: shown.rows.flatMap((one) => ('step' in one ? [one.step] : [])),
    spans: shown.rows.flatMap((one) => ('span' in one ? [one.span] : [])),
    cursor: shown.last && `${page}.${shown.last}`
  }
}
