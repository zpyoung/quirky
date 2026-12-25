import { transformSync } from 'esbuild'
import { expect, it } from 'vitest'
import { sha256 } from '../content-digest'
import { matchedWorkspace } from '../fixtures/matched-run'
import { recordedSpan, spanId } from '../fixtures/recorded-spans'

const A = `import { b } from './b'

export function start() {
  first()
  second()
}
function first() { b() }
function second() { b() }
export function idle() {}
`
const B = 'export function b() {}\n'
const START_AND_SILENT = `import { b } from './b'

export function start() {
  b()
  silent()
}
function silent() { b() }
`
const TWIN = 'export function twin() {}\n'
const FILES = {
  'src/a.ts': A,
  'src/b.ts': B,
  'src/twin.ts': TWIN,
  'src/copy/twin.ts': TWIN
}
const STEPS = JSON.stringify({
  version: 1,
  steps: [{ id: 'first', path: 'src/a.ts', symbol: 'first' }]
})

const { code, map } = transformSync(A, { loader: 'ts', sourcemap: true, sourcefile: 'src/a.ts' })
/** The same map, claiming that the code was made from another text. */
const foreignMap = JSON.stringify({ ...JSON.parse(map), sourcesContent: [`${A}//`] })

/** Where the call inside `second` is. */
function callInSecond(text: string) {
  const at = text.indexOf('b()', text.indexOf('function second'))
  const before = text.slice(0, at).split('\n')
  return { 'quirky.source.line': before.length, 'quirky.source.column': before.at(-1)!.length }
}

const at = (text: string, values: Record<string, unknown>) => ({
  'quirky.source.digest': sha256(text),
  ...values
})
const symbol = (name: string) => ({ 'quirky.source.symbol': name })
const built = (sourceMap: string) =>
  at(code, { ...callInSecond(code), 'quirky.source.map': sourceMap })
const place = (path: string, name: string) => ({ path, symbol: name })

const CASES: { attributes: Record<string, unknown>; parent?: number; match: object }[] = [
  {
    attributes: at(A, symbol('first')),
    match: { status: 'explicit', basis: ['source_symbol'], place: place('src/a.ts', 'first') }
  },
  {
    // Two functions call this one, and the span started in the first of them.
    attributes: at(B, symbol('b')),
    parent: 1,
    match: {
      status: 'inferred',
      basis: ['source_symbol', 'parent_span'],
      steps: [expect.any(String)]
    }
  },
  {
    attributes: at(B, symbol('b')),
    match: {
      status: 'ambiguous',
      reason: 'several_steps',
      place: place('src/b.ts', 'b'),
      steps: [expect.any(String), expect.any(String)]
    }
  },
  {
    attributes: at(A, callInSecond(A)),
    match: { status: 'inferred', basis: ['source_position'], place: place('src/a.ts', 'second') }
  },
  {
    attributes: built(sha256(map)),
    match: { status: 'inferred', basis: ['source_map'], place: place('src/a.ts', 'second') }
  },
  {
    attributes: built(sha256(foreignMap)),
    match: { status: 'unmatched', reason: 'file_not_in_index', place: null }
  },
  {
    attributes: built('d'.repeat(64)),
    match: { status: 'unmatched', reason: 'source_map_not_given' }
  },
  {
    attributes: at(TWIN, symbol('twin')),
    match: {
      status: 'ambiguous',
      reason: 'several_places',
      place: null,
      candidates: expect.arrayContaining([
        place('src/twin.ts', 'twin'),
        place('src/copy/twin.ts', 'twin')
      ])
    }
  },
  {
    attributes: { ...at(A, symbol('second')), 'quirky.step.id': 'first' },
    match: {
      status: 'ambiguous',
      basis: ['step_manifest', 'source_symbol'],
      reason: 'conflicting_evidence',
      candidates: [place('src/a.ts', 'first'), place('src/a.ts', 'second')]
    }
  },
  {
    attributes: at(A, symbol('idle')),
    match: { status: 'unmatched', reason: 'outside_flow', place: place('src/a.ts', 'idle') }
  },
  {
    attributes: at(A, symbol('gone')),
    match: { status: 'unmatched', reason: 'symbol_not_in_index' }
  }
]

it('chooses nothing while another call or another declared place could be the one', async () => {
  const { imported, match, recorded } = await matchedWorkspace({
    files: { 'src/a.ts': START_AND_SILENT, 'src/b.ts': B }
  })
  const steps = JSON.stringify({
    version: 1,
    steps: [
      { id: 'begin', path: 'src/a.ts', symbol: 'start' },
      { id: 'begin', path: 'src/moved.ts', symbol: 'start' }
    ]
  })
  const start = place('src/a.ts', 'start')
  const text = recorded(
    [
      recordedSpan(1, at(START_AND_SILENT, symbol('start'))),
      // `start` calls this one itself and through a function that records nothing.
      recordedSpan(2, at(B, symbol('b')), { parentSpanId: spanId(1) }),
      recordedSpan(3, { 'quirky.step.id': 'begin' })
    ],
    { 'quirky.steps.digest': sha256(steps) }
  )
  const answer = await match(await imported(text), { start, files: [{ text: steps }] })
  expect(answer.spans.map((span) => span.match)).toMatchObject([
    { status: 'explicit', place: start },
    { status: 'ambiguous', reason: 'several_steps', place: place('src/b.ts', 'b') },
    { status: 'ambiguous', reason: 'several_places', place: null, candidates: [start] }
  ])
})

it('keeps what a run states, what was inferred and what stays open apart', async () => {
  const { imported, match, recorded } = await matchedWorkspace({ files: FILES })
  const spans = CASES.map(({ attributes, parent }, index) =>
    recordedSpan(index + 1, attributes, parent ? { parentSpanId: spanId(parent) } : {})
  )
  const approvalId = await imported(recorded(spans, { 'quirky.steps.digest': sha256(STEPS) }))
  const answer = await match(approvalId, {
    start: { path: 'src/a.ts', symbol: 'start' },
    files: [{ text: STEPS }, { text: map }, { text: foreignMap }]
  })
  expect(answer).toMatchObject({
    files: [{ use: 'step_manifest' }, { use: 'source_map' }, { use: 'source_map' }],
    coverage: { matches: { explicit: 1, inferred: 3, ambiguous: 3, unmatched: 4 } }
  })
  expect(answer.spans).toHaveLength(CASES.length)
  for (const [index, { match: expected }] of CASES.entries()) {
    expect(answer.spans[index]?.match, `span ${index + 1}`).toMatchObject(expected)
  }
})
