import { expect, it } from 'vitest'
import {
  attributesOf,
  exportOf,
  RECORDED_RUN,
  recordedBy,
  recordedSpan,
  spanId,
  TRACE_ID
} from '../fixtures/recorded-spans'
import { OBSERVATION_LIMITS } from './observation-contract'
import { runBinding } from './run-binding'
import { readSpanExport } from './span-export'

const binding = runBinding.parse({ workspaceId: 'worktree:w1', ...RECORDED_RUN })
const PROJECT = 'project:p1'

function read(...resourceSpans: unknown[]) {
  const answer = readSpanExport(exportOf(...resourceSpans), PROJECT, binding)
  if (typeof answer === 'string') {
    throw new Error(answer)
  }
  return answer
}

const nested = (levels: number) => `${'['.repeat(levels)}${']'.repeat(levels)}`

it.each([
  ['a zip archive', 'PK\u0003\u0004\u0014\u0000', 'malformed_export'],
  ['encoded bytes', Buffer.from(exportOf()).toString('base64'), 'malformed_export'],
  ['another document', '{"spans": []}', 'malformed_export'],
  ['a list entry that is no object', '{"resourceSpans": [1]}', 'malformed_export'],
  ['hostile nesting', `{"resourceSpans": ${nested(200_000)}}`, 'nested_export'],
  ['nesting behind a quoted bracket', `{"]\\"]": ${nested(40)}}`, 'nested_export'],
  ['too many bytes', 'é'.repeat(OBSERVATION_LIMITS.exportBytes / 2 + 1), 'oversized_export']
])('refuses %s', (_name, text, reason) => {
  expect(readSpanExport(text, PROJECT, binding)).toBe(reason)
})

it('ignores brackets inside text when it measures nesting', () => {
  const span = recordedSpan(1, {}, { name: `\\"${'['.repeat(100)}` })
  expect(read(recordedBy([span])).observed).toHaveLength(1)
})

it.each([
  ['a path as operation', { attributes: attributesOf({ 'quirky.operation.id': 'src/app.ts' }) }],
  ['a sentence as step', { attributes: attributesOf({ 'quirky.step.id': 'hello there' }) }],
  ['a number as operation', { attributes: attributesOf({ 'quirky.operation.id': 7 }) }],
  ['a path as symbol', { attributes: attributesOf({ 'quirky.source.symbol': '/etc/passwd' }) }],
  ['a symbol without a file', { attributes: attributesOf({ 'quirky.source.symbol': 'load' }) }],
  ['a path as file digest', { attributes: attributesOf({ 'quirky.source.digest': 'src/app.ts' }) }],
  [
    'a line without a file',
    { attributes: attributesOf({ 'quirky.source.line': 1, 'quirky.source.column': 0 }) }
  ],
  [
    'a line without a column',
    {
      attributes: attributesOf({ 'quirky.source.digest': 'c'.repeat(64), 'quirky.source.line': 1 })
    }
  ],
  [
    'a source map without a position',
    {
      attributes: attributesOf({
        'quirky.source.digest': 'c'.repeat(64),
        'quirky.source.map': 'd'.repeat(64)
      })
    }
  ],
  ['a sequence of zero', { attributes: attributesOf({ 'quirky.sequence': 0 }) }],
  [
    'an attribute given twice',
    {
      attributes: [
        ...attributesOf({ 'quirky.step.id': 'one' }),
        ...attributesOf({ 'quirky.step.id': 'two' })
      ]
    }
  ],
  [
    'a nested value',
    { attributes: [{ key: 'quirky.step.id', value: { kvlistValue: { values: [] } } }] }
  ],
  ['itself as parent', { parentSpanId: spanId(1) }],
  ['a parent of the wrong shape', { parentSpanId: 'parent' }],
  ['an empty trace ID', { traceId: '0'.repeat(32) }],
  ['an unknown status', { status: { code: 9 } }],
  ['a link without a span', { links: [{ traceId: TRACE_ID }] }]
])('rejects a span with %s', (_name, fields) => {
  const { observed, refused } = read(recordedBy([recordedSpan(1, {}, fields)]))
  expect(observed).toEqual([])
  expect(refused).toMatchObject([{ reason: 'malformed_event' }])
})

it.each([
  ['a missing end', { endTimeUnixNano: undefined }, { unknown: 'missing_end' }, ['missing_end']],
  [
    'an end before the start',
    { endTimeUnixNano: '1' },
    { unknown: 'invalid_time' },
    ['invalid_time']
  ],
  [
    'a time that is text',
    { endTimeUnixNano: 'noon' },
    { unknown: 'invalid_time' },
    ['invalid_time']
  ],
  ['dropped attributes', { droppedAttributesCount: 3 }, 2000, ['dropped_attributes']],
  [
    'more links than an event may have',
    {
      links: Array.from({ length: 17 }, (_, at) => ({ traceId: TRACE_ID, spanId: spanId(at + 2) }))
    },
    2000,
    ['dropped_links']
  ]
])('keeps a span with %s and says what is missing', (_name, fields, durationMicros, missing) => {
  const [span] = read(recordedBy([recordedSpan(1, {}, fields)])).observed
  expect(span).toMatchObject({ durationMicros, coverage: { status: 'partial', missing } })
  expect(span?.links.length).toBeLessThanOrEqual(16)
})

it.each([
  ['another run', { 'quirky.run.id': 'ci-1' }],
  ['no run', { 'quirky.run.id': undefined }],
  ['another build', { 'quirky.build.digest': 'b'.repeat(40) }],
  ['another environment', { 'deployment.environment.name': 'production' }],
  ['another program', { 'service.name': 'billing' }],
  ['a member nobody approved', { 'quirky.member.key': 'repo-b' }]
])('keeps only a count of spans from %s', (_name, attributes) => {
  const answer = read(recordedBy([recordedSpan(1), recordedSpan(2)], attributes))
  expect(answer).toEqual({
    observed: [],
    refused: [],
    streams: [],
    foreign: 2,
    dropped: 0,
    omitted: 0
  })
})

it('gives one span another identity in another run or project', () => {
  const idOf = (project: string, run: string) => {
    const text = exportOf(recordedBy([recordedSpan(1)], { 'quirky.run.id': run }))
    const answer = readSpanExport(text, project, { ...binding, run })
    return typeof answer === 'string' ? answer : answer.observed[0]?.id
  }
  const ids = [idOf(PROJECT, 'ci-1'), idOf(PROJECT, 'ci-2'), idOf('project:p2', 'ci-1')]
  expect(new Set(ids).size).toBe(3)
  expect(idOf(PROJECT, 'ci-1')).toBe(ids[0])
})
