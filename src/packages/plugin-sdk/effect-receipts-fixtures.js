const STORED = {
  v: 1,
  kind: 'stage.launch',
  operationId: 'launch-1',
  hostId: 'local',
  workspaceId: 'folder:notes',
  taskId: 'task-1',
  attempt: 1,
  inputDigest: 'a'.repeat(64),
  observedRevision: null,
  authorizedBy: { kind: 'scope-lease', id: 'lease-1', epoch: 1 },
  policy: 'after-failure'
}

const POLICIES = ['never', 'after-failure', 'same-operation']

// state, observation, then the decision under each policy in POLICIES order
const TABLE = [
  ['succeeded', undefined, 'replay', 'replay', 'replay'],
  ['succeeded', 'not-started', 'replay', 'replay', 'replay'],
  ['canceled', undefined, 'replay', 'replay', 'replay'],
  ['canceled', 'not-started', 'replay', 'replay', 'replay'],
  ['failed', undefined, 'replay', 'execute', 'execute'],
  ['failed', 'unknown', 'replay', 'execute', 'execute'],
  ...['prepared', 'executing', 'unknown'].flatMap((state) => [
    [state, undefined, 'reconcile', 'reconcile', 'reconcile'],
    [state, 'started', 'replay', 'replay', 'replay'],
    [state, 'not-started', 'hold', 'execute', 'execute'],
    [state, 'unknown', 'hold', 'hold', 'execute'],
    [state, 'unsupported', 'hold', 'hold', 'execute']
  ])
]

function fixture(name, state, storedPatch, currentPatch, observed, expected) {
  return {
    name,
    stored: state === null ? null : { identity: { ...STORED, ...storedPatch }, state },
    current: { ...STORED, ...currentPatch },
    ...(observed === undefined ? {} : { observed }),
    expected
  }
}

export const EFFECT_DECISION_FIXTURES = [
  ...TABLE.flatMap(([state, observed, ...decisions]) =>
    POLICIES.map((policy, index) =>
      fixture(
        `${state}, ${observed ?? 'not yet looked up'}, ${policy}`,
        state,
        { policy },
        { policy },
        observed,
        decisions[index]
      )
    )
  ),
  fixture('no stored receipt', null, {}, {}, undefined, 'execute'),
  ...[
    ['kind', 'oneoff.start'],
    ['operationId', 'launch-2'],
    ['hostId', 'runtime:other'],
    ['workspaceId', 'folder:other'],
    ['taskId', null],
    ['inputDigest', 'b'.repeat(64)]
  ].map(([key, value]) =>
    fixture(`changed ${key}`, 'succeeded', {}, { [key]: value }, undefined, 'conflict')
  ),
  fixture(
    'a later attempt under a new lease is the same effect',
    'succeeded',
    {},
    { attempt: 2, authorizedBy: { kind: 'scope-lease', id: 'lease-2', epoch: 2 } },
    undefined,
    'replay'
  ),
  fixture(
    'a looser current policy cannot resend',
    'unknown',
    { policy: 'after-failure' },
    { policy: 'same-operation' },
    'unknown',
    'hold'
  ),
  fixture(
    'a stricter current policy stops a resend',
    'failed',
    { policy: 'same-operation' },
    { policy: 'never' },
    undefined,
    'replay'
  ),
  fixture(
    'a policy this version does not know never resends',
    'unknown',
    { policy: 'whenever' },
    { policy: 'same-operation' },
    'not-started',
    'hold'
  )
]
