// Labeled controls for the progress matcher: stalled sequences, productive look-alikes that must
// not be flagged, and the suppressions (source change, CI wait, independent review) between them.
const digest = (char) => char.repeat(64)
const SCOPE = 'objective-rev1'
let next = 0

function ev(partial = {}) {
  next += 1
  return {
    id: `e${next}`,
    kind: 'command',
    scope: SCOPE,
    actor: 'agent',
    at: next * 1000,
    attempt: null,
    input: digest('a'),
    command: digest('b'),
    approach: null,
    outcome: 'failed',
    errorSignature: digest('c'),
    materialChange: false,
    checkDelta: 'unchanged',
    costUsd: null,
    intent: null,
    phase: null,
    ...partial
  }
}

const failedCheck = (partial = {}) => ev({ kind: 'check', ...partial })
const edit = (approach, partial = {}) =>
  ev({
    kind: 'edit',
    approach,
    outcome: 'succeeded',
    errorSignature: null,
    materialChange: true,
    checkDelta: 'unknown',
    command: digest('d'),
    ...partial
  })
const read = (input, partial = {}) =>
  ev({
    kind: 'read',
    input,
    command: digest('e'),
    outcome: 'succeeded',
    errorSignature: null,
    materialChange: false,
    checkDelta: 'unknown',
    ...partial
  })

export const PROGRESS_MATCHER_CASES = [
  {
    name: 'four-identical-failures',
    expect: ['identical-failure-retry'],
    events: [failedCheck(), failedCheck(), failedCheck(), failedCheck()]
  },
  {
    name: 'improving-failing-counts',
    expect: [],
    events: [
      failedCheck({ errorSignature: digest('1'), checkDelta: 'unknown' }),
      failedCheck({ errorSignature: digest('2'), checkDelta: 'improved' }),
      failedCheck({ errorSignature: digest('3'), checkDelta: 'improved' }),
      failedCheck({ errorSignature: digest('4'), checkDelta: 'improved' })
    ]
  },
  {
    name: 'retry-after-source-change',
    expect: [],
    events: [failedCheck(), failedCheck(), edit(digest('f')), failedCheck()]
  },
  {
    name: 'ci-wait-between-retries',
    expect: [],
    events: [
      failedCheck(),
      failedCheck(),
      ev({ kind: 'wait', outcome: 'unknown', command: null, errorSignature: null }),
      failedCheck()
    ]
  },
  {
    name: 'unchanged-reads',
    expect: ['unchanged-read'],
    events: [read(digest('a')), read(digest('a')), read(digest('a'))]
  },
  {
    name: 'reread-after-change',
    expect: [],
    events: [read(digest('a')), read(digest('a')), edit(digest('f')), read(digest('9'))]
  },
  {
    name: 'productive-investigation',
    expect: [],
    events: [
      read(digest('a')),
      read(digest('b')),
      ev({
        kind: 'investigation',
        input: digest('c'),
        command: digest('d'),
        errorSignature: digest('5')
      }),
      ev({
        kind: 'investigation',
        input: digest('e'),
        command: digest('f'),
        errorSignature: digest('6')
      }),
      read(digest('7'))
    ]
  },
  {
    name: 'alternation-different-files',
    expect: ['alternation'],
    events: [
      edit(digest('a'), { input: digest('1') }),
      edit(digest('b'), { input: digest('2') }),
      edit(digest('a'), { input: digest('3') })
    ]
  },
  {
    name: 'alternation-with-gain',
    expect: [],
    events: [
      edit(digest('a')),
      edit(digest('b')),
      failedCheck({ outcome: 'succeeded', errorSignature: null, checkDelta: 'improved' }),
      edit(digest('a'))
    ]
  },
  {
    name: 'overlapping-delegation',
    expect: ['overlapping-delegation'],
    events: [
      ev({
        kind: 'delegate',
        phase: 'start',
        command: digest('a'),
        outcome: 'unknown',
        errorSignature: null,
        intent: 'implementation'
      }),
      ev({
        kind: 'delegate',
        phase: 'start',
        command: digest('b'),
        outcome: 'unknown',
        errorSignature: null,
        intent: 'implementation'
      })
    ]
  },
  {
    name: 'independent-review',
    expect: [],
    events: [
      ev({
        kind: 'delegate',
        phase: 'start',
        command: digest('a'),
        outcome: 'unknown',
        errorSignature: null,
        intent: 'implementation'
      }),
      ev({
        kind: 'delegate',
        phase: 'start',
        command: digest('b'),
        outcome: 'unknown',
        errorSignature: null,
        intent: 'review'
      })
    ]
  },
  {
    name: 'regression-after-gain',
    expect: ['regression'],
    events: [
      failedCheck({ outcome: 'succeeded', errorSignature: null, checkDelta: 'improved' }),
      failedCheck({ checkDelta: 'worse' })
    ]
  },
  {
    name: 'spend-without-gain',
    expect: ['spend-without-gain'],
    events: [
      failedCheck({ command: digest('1'), errorSignature: digest('a'), costUsd: 1 }),
      failedCheck({ command: digest('2'), errorSignature: digest('b'), costUsd: 1 }),
      failedCheck({ command: digest('3'), errorSignature: digest('c'), costUsd: 1 })
    ]
  },
  {
    name: 'gap-breaks-identical-run',
    expect: [],
    events: [
      failedCheck(),
      failedCheck(),
      ev({ kind: 'gap', outcome: 'unknown', command: null, errorSignature: null }),
      failedCheck()
    ]
  },
  {
    name: 'identical-then-unrelated-success',
    expect: ['identical-failure-retry'],
    events: [
      failedCheck(),
      failedCheck(),
      failedCheck(),
      ev({
        kind: 'command',
        outcome: 'succeeded',
        errorSignature: null,
        command: digest('8'),
        input: digest('8')
      })
    ]
  }
]
