import { expect, it } from 'vitest'
import type { ReadSpan } from '../observation/observation-contract'
import type { SpanPlaces } from '../observed-flow/span-places'
import { judgeOnce, type OnceJudgement, type PlacedRun } from './once-rule'

const HERE = { path: 'src/send.ts', symbol: 'send' }
const THERE = { path: 'src/log.ts', symbol: 'log' }

const at = (...places: SpanPlaces['places']): SpanPlaces => ({
  basis: ['step_manifest'],
  places,
  stated: true
})
const doubted = (reason: string, ...places: SpanPlaces['places']): SpanPlaces => ({
  ...at(...places),
  reason
})

type Recorded = Partial<ReadSpan> & { place?: SpanPlaces }
type Spans = Record<string, Recorded>

/** One program whose spans have the numbers of their positions, unless a test says otherwise. */
function placed(spans: Spans, run: Partial<PlacedRun['run']> = {}): PlacedRun {
  const recorded = Object.entries(spans).map(([id, { place: _place, ...span }], index) => ({
    id,
    trace: 't',
    parent: null,
    links: [],
    stream: 's',
    sequence: index + 1,
    durationMicros: 1,
    status: 'ok' as const,
    operation: 'o',
    step: null,
    manifest: null,
    source: null,
    coverage: { status: 'complete' as const, missing: [] },
    gaps: [],
    ...span
  }))
  const held = recorded.length
  return {
    run: {
      spans: recorded,
      unread: 0,
      repeatedStreams: new Set(),
      summary: {
        held,
        refused: { unsupported_version: 0, malformed_event: 0, revision_conflict: 0 },
        missingParents: 0,
        streams: [
          { stream: 's', held, expected: held, sampling: 1, missing: [], omittedMissing: 0 }
        ],
        omittedStreams: 0,
        imports: []
      },
      ...run
    },
    places: new Map(Object.entries(spans).map(([id, { place }]) => [id, place ?? at(HERE)]))
  }
}

const judge = (...run: Parameters<typeof placed>): OnceJudgement => judgeOnce(placed(...run), HERE)
const said = ({ result, doubts }: OnceJudgement) => [result, ...doubts.map(({ reason }) => reason)]
const inside = (path = HERE.path) => ({ path, symbol: `${HERE.symbol}>@exclusive` })
const step = (name: string) => ({ step: name.repeat(32) })
const startedOn = (line: number) => ({
  source: { file: 'src/send.ts', symbol: null, position: { line, column: 0 }, map: null }
})
const FAILED = { status: 'error' } as const
const UNCOUNTED = { sequence: { unknown: 'not_reported' } }

it.each<{ title: string; spans: Spans }>([
  { title: 'two roots', spans: { a: {}, b: {} } },
  { title: 'two siblings', spans: { a: FAILED, b: { parent: 'a' }, c: { parent: 'a' } } },
  {
    title: 'two traces, one without its root',
    spans: { a: { parent: 'gone' }, b: { trace: 'u' } }
  },
  {
    title: 'one step twice beside another one of the same call',
    spans: { a: step('a'), b: step('a'), c: step('b') }
  },
  { title: 'a step beside a place without one', spans: { a: step('a'), b: startedOn(3) } },
  {
    title: 'two beside a span that nobody can place',
    spans: { a: {}, b: {}, c: { place: doubted('not_mapped') } }
  }
])('flags $title', ({ spans }) => {
  expect(judge(spans)).toMatchObject({
    result: 'counterexample',
    repeated: [{ operation: 'o', completions: 2 }]
  })
})

it.each<{ title: string; spans: Spans; reasons: string[] }>([
  // Each of these has two completions, and would be flagged without the fact in its title.
  {
    title: 'a parent that is gone in one trace',
    spans: { a: {}, b: { parent: 'gone' } },
    reasons: ['nesting_unknown']
  },
  {
    title: 'parents that lead in a circle',
    spans: { a: { parent: 'b' }, b: { parent: 'a' } },
    reasons: ['nesting_unknown']
  },
  {
    title: 'a circle around both',
    spans: {
      a: { parent: 'c' },
      b: { parent: 'd' },
      c: { parent: 'd', place: at(THERE) },
      d: { parent: 'c', place: at(THERE) }
    },
    reasons: ['nesting_unknown']
  },
  {
    title: 'one of several places',
    spans: { a: {}, b: { place: doubted('several_places', HERE, THERE) } },
    reasons: ['place_ambiguous']
  },
  {
    title: 'a callback inside the function',
    spans: { a: { place: at(inside()) }, b: { place: at(inside()) } },
    reasons: ['place_ambiguous']
  },
  {
    title: 'one of several callbacks inside the function',
    spans: { a: {}, b: { place: doubted('several_places', inside(), THERE) } },
    reasons: ['place_ambiguous']
  },
  {
    title: 'two steps that one call can have made',
    spans: { a: step('a'), b: step('b') },
    reasons: ['several_steps']
  },
  {
    title: 'two positions in the function',
    spans: { a: startedOn(3), b: startedOn(5) },
    reasons: ['several_steps']
  },
  {
    title: 'evidence against its only place',
    spans: { a: {}, b: { place: doubted('conflicting_evidence', HERE) } },
    reasons: ['place_ambiguous']
  },
  {
    title: 'evidence that contradicts itself about other places',
    spans: { a: {}, b: { place: doubted('conflicting_evidence', THERE) } },
    reasons: ['place_unknown']
  },
  {
    title: 'places nobody knows',
    spans: { a: { place: doubted('no_source_evidence') }, b: { place: doubted('not_mapped') } },
    reasons: ['place_unknown']
  },
  {
    title: 'an unknown place without an operation',
    spans: { a: {}, b: { operation: null, place: doubted('no_source_evidence') } },
    reasons: ['place_unknown']
  },
  {
    title: 'a place there was no time to find',
    spans: { a: {}, b: { place: doubted('limit_reached') } },
    reasons: ['limit_reached']
  }
])('leaves it open with $title', ({ spans, reasons }) => {
  expect(said(judge(spans))).toEqual(['unknown', ...reasons])
})

it.each<{ title: string; spans: Spans; repeats?: string[]; reason: string }>([
  { title: 'started before', spans: { a: FAILED, b: {} }, reason: 'retried' },
  {
    title: 'started before, with another operation in between',
    spans: { a: FAILED, x: { operation: 'p' }, b: {} },
    reason: 'retried'
  },
  {
    title: 'is linked, though nobody counted',
    spans: { a: { ...FAILED, ...UNCOUNTED }, b: { ...UNCOUNTED, links: ['a'] } },
    reason: 'retried'
  },
  {
    title: 'names another step',
    spans: { a: { ...FAILED, ...step('a') }, b: step('b') },
    reason: 'several_steps'
  },
  { title: 'started after', spans: { a: {}, b: FAILED }, reason: 'failed_after_completion' },
  {
    title: 'has the same number',
    spans: { a: { ...FAILED, sequence: 7 }, b: { sequence: 7 } },
    repeats: ['s'],
    reason: 'attempt_order_unknown'
  },
  {
    title: 'is linked in a circle',
    spans: { a: { ...FAILED, ...UNCOUNTED, links: ['b'] }, b: { ...UNCOUNTED, links: ['a'] } },
    reason: 'attempt_order_unknown'
  },
  {
    title: 'is one of two, and only the other started before',
    spans: { a: FAILED, b: {}, c: { ...FAILED, ...UNCOUNTED } },
    reason: 'attempt_order_unknown'
  },
  { title: 'is around it', spans: { a: FAILED, b: { parent: 'a' } }, reason: 'nested_attempts' },
  {
    title: 'can be around it',
    spans: { a: FAILED, b: { parent: 'gone' } },
    reason: 'nesting_unknown'
  }
])('calls a failed attempt beside a completion $reason when it $title', (one) => {
  const { spans, repeats = [], reason } = one
  const answer = judge(spans, { repeatedStreams: new Set(repeats) })
  expect(said(answer)).toEqual(['unknown', reason])
  expect(answer.retries.length).toBe(reason === 'retried' ? 1 : 0)
  // The failure is what leaves it open: had it completed too, only nesting or steps could.
  const completed = Object.entries(spans).map(([id, span]) => [id, { ...span, status: 'ok' }])
  const twin = judge(Object.fromEntries(completed), { repeatedStreams: new Set(repeats) })
  const staysOpen = reason.startsWith('nest') || reason === 'several_steps'
  expect(twin.result).toBe(staysOpen ? 'unknown' : 'counterexample')
})

it('sees nothing twice in single attempts and in code that is somewhere else', () => {
  const others: Spans[] = [
    { a: {} },
    { a: FAILED },
    { a: {}, b: { operation: 'p' } },
    { a: {}, b: { place: at(THERE) } },
    { a: {}, b: { place: at(inside('src/log.ts')) } },
    // Neither can be the linked function, which the index has.
    { a: {}, b: { place: doubted('step_not_declared') } },
    { a: {}, b: { place: doubted('several_places', THERE) } },
    // One attempt, wherever it ran.
    { a: {}, b: { operation: 'p', place: doubted('no_source_evidence') } }
  ]
  for (const spans of others) {
    expect(said(judge(spans))).toEqual(['none_seen'])
  }
})

it('tells a run without this function from one that was not read or not placed', () => {
  const elsewhere = { a: { place: at(THERE) } }
  expect(said(judge(elsewhere))).toEqual(['unknown', 'no_span'])
  expect(said(judge(elsewhere, { unread: 3 }))).toEqual(['unknown', 'spans_left_out'])
  expect(judge({ a: { operation: 'p', place: doubted('no_source_evidence') } }).doubts).toEqual([
    { reason: 'place_unknown', count: 1 }
  ])
})

it('counts attempts that all failed or never ended over every operation', () => {
  const unended = { durationMicros: { unknown: 'missing_end' } }
  expect(
    judge({
      a: FAILED,
      b: FAILED,
      c: { ...FAILED, operation: 'p' },
      d: { ...FAILED, operation: 'p' },
      e: { ...unended, operation: 'q' }
    }).doubts
  ).toEqual([
    { reason: 'attempts_failed', count: 4 },
    { reason: 'outcome_unknown', count: 1 }
  ])
})

it('counts the step that completed most often', () => {
  const [a, b] = [step('a'), step('b')]
  const { repeated } = judge({ a, b, c: a, d: b, e: b })
  expect(repeated).toMatchObject([{ completions: 3, omitted: 0 }])
})

it('counts only completions that are all separate, and shows them first', () => {
  const many = Object.fromEntries(
    Array.from({ length: 9 }, (_, index) => [`f${index}`, FAILED] as const)
  )
  // `d` can lie inside `b` or `c`, so it adds nothing.
  const answer = judge({ ...many, b: {}, c: {}, d: { parent: 'gone' } })
  expect(answer.repeated).toMatchObject([{ completions: 2, omitted: 4 }])
  const shown = answer.repeated[0]!.attempts
  expect(shown.map(({ span }) => span)).toEqual(['f0', 'f1', 'f2', 'f3', 'f4', 'f5', 'b', 'c'])
  expect(shown.at(-1)!.startedAfter).toContainEqual({ span: 'b', basis: ['sequence'] })
})
