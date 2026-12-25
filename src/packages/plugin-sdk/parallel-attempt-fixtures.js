const START = 'content:start'

const reserved = (attempt, wave = 1) => ({ type: 'reserved', attempt, wave, boundMicros: 30 })
const sent = (attempt) => ({ type: 'sent', attempt })
const ended = (attempt, costMicros = 10, proof = 'exited') => ({
  type: 'ended',
  attempt,
  proof,
  costMicros
})
const submitted = (attempt, content = `content:${attempt}`) => ({
  type: 'submitted',
  attempt,
  content
})
const closed = (wave = 1) => ({ type: 'closed', wave })
const checked = (attempt, verdict = 'passed') => ({ type: 'checked', attempt, verdict })
const advanced = (wave, picked) => ({ type: 'advanced', wave, picked })
const froze = { type: 'froze' }

/** One attempt that was sent, ended as it should and handed in its files. */
const finished = (attempt, content) => [sent(attempt), ended(attempt), submitted(attempt, content)]

function fixture(name, events, expected) {
  return {
    name,
    start: START,
    events,
    expected: {
      eligible: [],
      unchanged: [],
      duplicates: [],
      late: [],
      parent: 'start',
      heldMicros: 0,
      ...expected
    }
  }
}

/** Data only, so every runner of parallel attempts runs the same cases against its own code. */
export const PARALLEL_ATTEMPT_FIXTURES = [
  fixture(
    'two successes, one failed constraint and a copy',
    [
      ...['a', 'b', 'c', 'd'].map((attempt) => reserved(attempt)),
      ...finished('a'),
      ...finished('b'),
      ...finished('c'),
      ...finished('d', 'content:a'),
      closed(),
      checked('a'),
      checked('b'),
      checked('c', 'failed'),
      froze
    ],
    { eligible: ['a', 'b'], duplicates: [['d', 'a']] }
  ),
  fixture(
    'the lowest lane is the original, whoever finished first, and repeating a copy changes nothing',
    [
      reserved('a'),
      reserved('b'),
      ...finished('b', 'content:same'),
      submitted('b', 'content:same'),
      ...finished('a', 'content:same'),
      closed(),
      submitted('b', 'content:same'),
      checked('a'),
      froze
    ],
    { eligible: ['a'], duplicates: [['b', 'a']] }
  ),
  fixture(
    'an attempt that changed nothing is no result',
    [
      reserved('a'),
      reserved('b'),
      ...finished('a', START),
      ...finished('b'),
      closed(),
      checked('b'),
      froze
    ],
    { eligible: ['b'], unchanged: ['a'] }
  ),
  fixture(
    'files handed in after the selection are late, but their cost counts',
    [
      reserved('a'),
      reserved('b'),
      ...finished('a'),
      sent('b'),
      closed(),
      checked('a'),
      froze,
      ended('b', 25),
      submitted('b'),
      checked('b')
    ],
    { eligible: ['a'], late: ['b'] }
  ),
  fixture(
    'an expired attempt nobody saw stop has no result and keeps its hold',
    [
      reserved('a'),
      reserved('b'),
      ...finished('a'),
      sent('b'),
      ended('b', null, 'unproven'),
      submitted('b'),
      closed(),
      checked('a'),
      froze
    ],
    { eligible: ['a'], late: ['b'], heldMicros: 30 }
  ),
  fixture(
    'unknown usage keeps the whole hold and does not cost the result',
    [
      reserved('a'),
      reserved('b'),
      sent('a'),
      ended('a', null),
      submitted('a'),
      ...finished('b'),
      closed(),
      checked('a'),
      checked('b', 'unknown'),
      froze
    ],
    { eligible: ['a'], heldMicros: 30 }
  ),
  fixture(
    'a stale check cannot change a frozen set',
    [
      reserved('a'),
      reserved('b'),
      reserved('c'),
      ...finished('a'),
      ...finished('b'),
      ...finished('c'),
      closed(),
      checked('a'),
      checked('b', 'failed'),
      froze,
      checked('a', 'failed'),
      checked('b'),
      checked('c')
    ],
    { eligible: ['a'] }
  ),
  fixture(
    'a later wave builds on a verified result, and an earlier attempt can no longer join',
    [
      reserved('a'),
      reserved('b'),
      reserved('c', 2),
      reserved('d', 2),
      ...finished('a'),
      sent('b'),
      closed(1),
      checked('a'),
      advanced(2, 'a'),
      ended('b'),
      submitted('b'),
      ...finished('c'),
      sent('d'),
      ended('d'),
      closed(2),
      checked('c'),
      froze
    ],
    { eligible: ['a', 'c'], late: ['b'], parent: 'a' }
  ),
  ...[
    ['failing', 'failed'],
    ['unknown', 'unknown']
  ].map(([name, verdict]) =>
    fixture(
      `a later wave never builds on a result whose checks are ${name}`,
      [
        reserved('a'),
        reserved('b', 2),
        ...finished('a'),
        closed(1),
        checked('a', verdict),
        advanced(2, 'a'),
        ...finished('b'),
        closed(2),
        checked('b'),
        froze
      ],
      { eligible: ['b'] }
    )
  ),
  fixture(
    'a later wave never builds on a copy',
    [
      reserved('a'),
      reserved('b'),
      reserved('c', 2),
      ...finished('a', 'content:same'),
      ...finished('b', 'content:same'),
      closed(1),
      checked('a'),
      advanced(2, 'b'),
      closed(2),
      froze
    ],
    { eligible: ['a'], duplicates: [['b', 'a']], heldMicros: 30 }
  )
]

const size = { id: 'size', unit: 'KB', direction: 'minimize', tolerance: 1, limit: null }
const time = { id: 'time', unit: 'ms', direction: 'minimize', tolerance: 5, limit: null }
const measured = (unit, value, uncertainty = null) => ({
  value,
  unit,
  uncertainty,
  samples: null,
  reason: value === null ? 'not_measured' : null,
  evidence: []
})
const run = (kilobytes, milliseconds, overrides = {}) => ({
  start: START,
  objective: 'objective:1',
  environment: 'environment:1',
  workers: ['small', 'large', 'large', 'small'],
  shareMicros: 30,
  spentMicros: 100,
  result: { size: measured('KB', kilobytes), time: measured('ms', milliseconds) },
  ...overrides
})
const pair = (name, parallel, sequential, expected) => ({
  name,
  metrics: [size, time],
  parallel,
  sequential,
  expected
})

/** Matched runs. A run that differs in anything but its order of work proves nothing. */
export const MATCHED_RUN_FIXTURES = [
  pair('one at a time wins on size', run(100, 200), run(80, 200), 'sequential'),
  pair('parallel wins on time', run(100, 150), run(100, 200), 'parallel'),
  pair('differences within the tolerance are no difference', run(100, 200), run(101, 196), 'same'),
  pair(
    'spending within a tenth is equal',
    run(100, 150),
    run(100, 200, { spentMicros: 91 }),
    'parallel'
  ),
  pair('each is better at something', run(80, 300), run(100, 200), 'inconclusive'),
  pair(
    'readings overlap',
    run(90, 200),
    run(80, 200, {
      result: { size: measured('KB', 80, { low: 70, high: 95 }), time: measured('ms', 200) }
    }),
    'inconclusive'
  ),
  pair('one result was never measured', run(80, null), run(100, 200), 'inconclusive'),
  pair('a cost is unknown', run(80, 200), run(100, 200, { spentMicros: null }), 'inconclusive'),
  pair('one spent far more', run(80, 200), run(100, 200, { spentMicros: 60 }), 'inconclusive'),
  pair('one settled on no result', run(80, 200), run(100, 200, { result: null }), 'inconclusive'),
  ...[
    ['starts', { start: 'content:other' }],
    ['objectives', { objective: 'objective:2' }],
    ['machines', { environment: 'environment:2' }],
    ['workers', { workers: ['small', 'small', 'large', 'large'] }],
    ['shares', { shareMicros: 40 }]
  ].map(([differs, overrides]) =>
    pair(`the ${differs} differ`, run(80, 200), run(100, 200, overrides), 'inconclusive')
  )
]
