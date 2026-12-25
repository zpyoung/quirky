const sha = (character) => character.repeat(64)
const TEST = sha('a')
const BUILD = sha('b')
const TIMEOUT = sha('1')
const TYPE_ERROR = sha('2')

function action(id, changes = {}) {
  return {
    kind: 'action',
    id,
    attempt: { n: 1, attempt: 1 },
    scope: 'objective-1',
    actor: 'agent',
    input: 'dataset-1',
    command: TEST,
    outcome: 'failed',
    errorSignature: TIMEOUT,
    change: 'unchanged',
    checkDelta: 'unchanged',
    otherActivity: 0,
    ...changes
  }
}

function history(events, changes = {}) {
  return { version: 1, coverage: 'all-actions', ending: 'complete', events, ...changes }
}

/** `sameActions` lists the IDs of events that ran one command on one input in one scope. */
function readable(name, value, sameActions = []) {
  return { name, value, problem: null, sameActions }
}

function unreadable(name, value, problem = 'malformed_history') {
  return { name, value, problem, sameActions: [] }
}

/** Data only, so every producer and matcher runs the same cases. */
export const ATTEMPT_HISTORY_FIXTURES = [
  readable('no events', history([])),
  readable('one command repeated', history([action('e1'), action('e2'), action('e3')]), [
    ['e1', 'e2', 'e3']
  ]),
  readable(
    'identical commands with changed inputs',
    history([action('e1'), action('e2', { input: 'dataset-2' })])
  ),
  readable(
    'the same command for two queue items',
    history([action('e1'), action('e2', { scope: 'objective-1.item-2' })])
  ),
  readable(
    'a repeat with a different result',
    history([
      action('e1'),
      action('e2', { errorSignature: TYPE_ERROR, change: 'changed', checkDelta: 'improved' })
    ]),
    [['e1', 'e2']]
  ),
  readable(
    'two commands that take turns',
    history([
      action('e1'),
      action('e2', { command: BUILD }),
      action('e3'),
      action('e4', { command: BUILD })
    ]),
    [
      ['e1', 'e3'],
      ['e2', 'e4']
    ]
  ),
  readable(
    'unknown input is never the same',
    history([action('e1', { input: null }), action('e2', { input: null })])
  ),
  readable(
    'user activity between repeats',
    history([action('e1'), action('e2', { otherActivity: 3, change: 'changed' })]),
    [['e1', 'e2']]
  ),
  readable(
    'a gap between repeats',
    history([
      action('e1'),
      { kind: 'gap', id: 'g1', reason: 'restart', missing: null },
      action('e2')
    ]),
    [['e1', 'e2']]
  ),
  readable(
    'recording that stopped early',
    history([action('e1', { outcome: 'unknown', errorSignature: null, checkDelta: 'unknown' })], {
      ending: 'incomplete'
    })
  ),
  readable(
    'checks only, with older attempts dropped',
    history(
      [
        { kind: 'gap', id: 'g1', reason: 'dropped', missing: 12 },
        action('e1', { actor: 'host', otherActivity: null }),
        action('e2', { attempt: { n: 2, attempt: 1 }, actor: 'host', otherActivity: null })
      ],
      { coverage: 'checks-only', ending: 'running' }
    ),
    [['e1', 'e2']]
  ),
  unreadable('newer version', history([], { version: 2 }), 'unsupported_version'),
  unreadable('raw command', history([action('e1', { command: 'pnpm test --token secret' })])),
  unreadable('worker reasoning beside an event', history([action('e1', { reasoning: 'I think' })])),
  unreadable('repeated event ID', history([action('e1'), action('e1')])),
  unreadable('error signature on a success', history([action('e1', { outcome: 'succeeded' })])),
  unreadable('event without a kind', history([{ id: 'e1' }])),
  unreadable(
    'too many events',
    history(Array.from({ length: 501 }, (_, index) => action(`e${index}`)))
  )
]
