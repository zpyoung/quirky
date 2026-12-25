const PROJECT = 'project:service'
const ROOT = 'run-1'
const REQUIRED = { blocksCompletion: true, cancelWithParent: true, sharesBudget: false }
const OBSERVER = { blocksCompletion: false, cancelWithParent: false, sharesBudget: false }
const SHARED = { ...REQUIRED, sharesBudget: true }

const ok = (extra = {}) => ({ ok: true, ...extra })
const no = (reason, extra = {}) => ({ ok: false, reason, ...extra })
const replayed = (attemptState) => ok({ replayed: true, ...(attemptState ? { attemptState } : {}) })
const now = (attemptState) => ok({ attemptState })

function child(id, options = {}) {
  return {
    id,
    parentId: ROOT,
    projectKey: PROJECT,
    hostId: 'local',
    workspaceId: null,
    writes: false,
    leaseId: null,
    relation: REQUIRED,
    ...options
  }
}

const writer = (workspaceId, options = {}) => ({ workspaceId, writes: true, ...options })

function reservation(opId, { cost = null, kind = 'worker' }) {
  return {
    opId,
    digest: `sha:${opId}`,
    allowanceId: 'loop',
    kind,
    pool: 'work',
    round: null,
    slots: 1,
    uses: {},
    metered: true,
    bound: { costMicros: cost, activeMs: null },
    boundKind: { costMicros: cost === null ? 'none' : 'estimate', activeMs: 'none' }
  }
}

const open = (options = {}, outcome = ok()) => [
  {
    type: 'open',
    rootId: ROOT,
    projectKey: PROJECT,
    hostId: 'local',
    generation: 1,
    policy: 'all-settled',
    ...options
  },
  outcome
]
const resume = (generation, at, outcome = ok()) => [{ type: 'resume', generation, at }, outcome]
const attach = (id, options = {}, outcome = now('reserved'), rest = {}) => {
  const {
    attempt = 1,
    at = 1,
    generation = 1,
    cost,
    kind,
    asks,
    ...described
  } = {
    ...options,
    ...rest
  }
  const opId = `${id}:${attempt}`
  return [
    {
      type: 'attach',
      generation,
      child: child(id, described),
      attempt,
      opId,
      ...(described.relation?.sharesBudget
        ? { reservation: { ...reservation(opId, { cost, kind }), ...asks } }
        : {}),
      at
    },
    outcome
  ]
}
const on = (type, childId, at, fields, outcome, attempt = 1) => [
  { type, childId, attempt, at, ...fields },
  outcome
]
const dispatch = (id, outcome = now('dispatched'), { attempt = 1, at = 2, generation = 1 } = {}) =>
  on('dispatch', id, at, { generation }, outcome, attempt)
const bind = (id, sessionId, outcome = ok(), extra = {}) =>
  on('bind', id, 3, { sessionId, ...extra }, outcome)
const observe = (id, at, state, outcome = now(state), extra = {}) =>
  on('observe', id, at, { state, ...extra }, outcome)
const end = (id, at, outcome, extra = {}, expected = now('done'), attempt = 1) =>
  on('end', id, at, { outcome, ...extra }, expected, attempt)
const exited = (id, at, outcome = 'unknown', expected = now('done')) =>
  end(id, at, outcome, { proof: 'exited' }, expected)
const stopped = (id, at) =>
  end(id, at, 'cancelled', { basis: 'stop-acknowledged', proof: 'exited' })
const usage = (id, at, cumulativeMicros, chargedMicros, final = true, attempt = 1) =>
  on(
    'usage',
    id,
    at,
    { cumulativeMicros, quality: 'reported', final },
    ok({ chargedMicros }),
    attempt
  )
const cancel = (options = {}, outcome = ok()) => [
  { type: 'cancel', generation: 1, at: 50, ...options },
  outcome
]
const close = (outcome = ok(), generation = 1) => [{ type: 'close', generation }, outcome]
const start = (id, options) => [attach(id, options), dispatch(id), observe(id, 5, 'working')]
const blocker = (childId, reason, attempt = 1) => ({ childId, attempt, reason })
const allowance = (limits, deadlineAt = null, extra = {}) => ({
  allowance: { id: 'loop', parentId: null, state: 'open', limits, deadlineAt, ...extra }
})

function fixture(name, steps, view) {
  return { name, steps: steps.map(([event, outcome]) => ({ event, outcome })), view }
}

const waitingFor = (...blockers) => ({
  completion: { status: 'waiting', result: null, decidedBy: null, blockers }
})
const settling = (result, decidedBy, ...blockers) => ({
  completion: { status: 'settling', result, decidedBy, blockers }
})
const complete = (result, decidedBy = null) => ({
  completion: { status: 'complete', result, decidedBy, blockers: [] }
})

const MONITOR = { ...writer('folder:notes'), relation: OBSERVER }

/** Data only, so every engine that keeps child tasks runs the same cases. */
export const CHILD_TASK_FIXTURES = [
  fixture(
    'a reviewer waiting for permission keeps its parent open',
    [
      open(),
      ...start('review'),
      observe('review', 6, 'waiting'),
      close(no('children-open', { blockers: [blocker('review', 'waiting')] }))
    ],
    waitingFor(blocker('review', 'waiting'))
  ),
  fixture(
    'a finished child with a build of its own still running is not finished',
    [
      open(),
      ...start('review'),
      observe('review', 6, 'idle', now('idle'), {
        delegated: [
          { id: 'build', kind: 'command', state: 'working' },
          { id: 'tail', kind: 'monitor', state: 'monitoring' }
        ]
      }),
      end('review', 7, 'succeeded')
    ],
    waitingFor(blocker('review', 'delegated-work'))
  ),
  fixture(
    'a reported result does not finish a child that is seen waiting afterwards',
    [
      open(),
      ...start('review'),
      end('review', 6, 'succeeded'),
      observe('review', 7, 'waiting'),
      end('review', 6, 'succeeded', {}, replayed('waiting')),
      observe('review', 8, 'unverifiable')
    ],
    waitingFor(blocker('review', 'unverifiable'))
  ),
  fixture(
    'a monitor inside a child does not hold it open',
    [
      open(),
      ...start('review'),
      observe('review', 6, 'idle', now('idle'), {
        delegated: [{ id: 'tail', kind: 'monitor', state: 'monitoring' }]
      }),
      end('review', 7, 'succeeded')
    ],
    complete('succeeded')
  ),
  fixture(
    'a result is ready before the writer gives its workspace back',
    [
      open(),
      ...start('w', writer('folder:notes')),
      end('w', 6, 'succeeded'),
      attach('w2', writer('folder:notes'), no('workspace-busy')),
      close(no('children-open', { blockers: [blocker('w', 'not-stopped')] }))
    ],
    {
      ...complete('succeeded'),
      heldWorkspaces: [{ workspaceId: 'folder:notes', childId: 'w', attempt: 1 }]
    }
  ),
  fixture(
    'a cancelled parent stops children before their parents and waits for proof',
    [
      open(),
      ...start('w', writer('folder:notes')),
      ...start('w.review', { parentId: 'w' }),
      cancel(),
      cancel({}, replayed()),
      attach('late', {}, no('parent-not-running')),
      observe('w', 51, 'unverifiable')
    ],
    {
      state: 'cancelling',
      ...settling(
        'cancelled',
        null,
        blocker('w.review', 'not-stopped'),
        blocker('w', 'not-stopped')
      ),
      pendingStops: [blocker('w.review', 'not-stopped'), blocker('w', 'not-stopped')],
      heldWorkspaces: [{ workspaceId: 'folder:notes', childId: 'w', attempt: 1 }]
    }
  ),
  fixture(
    'a cancelled parent waits for required work its cancel could not reach',
    [
      open(),
      ...start('w'),
      ...start('w.release', { parentId: 'w', relation: { ...REQUIRED, cancelWithParent: false } }),
      cancel(),
      stopped('w', 51)
    ],
    settling('cancelled', null, blocker('w.release', 'running'))
  ),
  fixture(
    'a cancelled child is settled by its proof, and its own later result wins',
    [
      open(),
      ...start('w', writer('folder:notes')),
      cancel({ childId: 'w' }),
      stopped('w', 52),
      end('w', 53, 'succeeded'),
      close()
    ],
    { state: 'closed', ...complete('succeeded'), heldWorkspaces: [], pendingStops: [] }
  ),
  fixture(
    'an independent monitor neither holds its parent open nor gains any right over it',
    [
      open(allowance({ costMicros: 100 })),
      attach('watch', MONITOR, no('write-denied')),
      attach(
        'watch',
        { relation: { ...OBSERVER, sharesBudget: true }, cost: 1 },
        no('spend-denied')
      ),
      ...start('watch', { relation: OBSERVER }),
      ...start('w', { relation: SHARED, cost: 40 }),
      attach('watch.helper', { parentId: 'watch' }, no('delegate-denied')),
      on(
        'usage',
        'watch',
        6,
        { cumulativeMicros: 25, quality: 'reported', final: true },
        no('spend-denied')
      ),
      cancel({ by: 'watch' }, no('cancel-denied')),
      cancel({ by: 'watch', childId: 'w' }, no('cancel-denied')),
      cancel({ childId: 'watch' }, no('cancel-denied')),
      attach('watch', { relation: REQUIRED }, no('child-mismatch')),
      exited('w', 7, 'succeeded'),
      cancel(),
      close()
    ],
    { state: 'closed', ...complete('cancelled'), pendingStops: [] }
  ),
  fixture(
    'an interrupted parent keeps its required child and gives its observer nothing',
    [
      open(allowance({ costMicros: 100, concurrency: 2 }, 1000)),
      ...start('w', writer('folder:notes', { relation: SHARED, cost: 40 })),
      ...start('watch', { relation: OBSERVER }),
      resume(2, 10),
      resume(1, 11, no('stale-generation')),
      cancel({}, no('stale-generation')),
      cancel({ generation: 2, by: 'watch' }, no('cancel-denied')),
      attach('w', writer('folder:notes', { relation: SHARED, cost: 40 }), no('attempt-open'), {
        attempt: 2,
        generation: 2,
        at: 12
      }),
      observe('w', 6, 'working', replayed('unverifiable')),
      close(no('children-open', { blockers: [blocker('w', 'unverifiable')] }), 2)
    ],
    {
      generation: 2,
      ...waitingFor(blocker('w', 'unverifiable')),
      heldWorkspaces: [{ workspaceId: 'folder:notes', childId: 'w', attempt: 1 }],
      budget: {
        allowanceId: 'loop',
        deadlineAt: 1000,
        spentMicros: null,
        heldMicros: 40,
        limitMicros: 100,
        remainingMicros: 60,
        remainingIsUpperBound: true,
        concurrency: { used: 1, limit: 2 }
      }
    }
  ),
  fixture(
    'an exit nobody can explain blocks until a result arrives',
    [
      open(),
      ...start('w', writer('worktree:remote', { hostId: 'runtime:mini' })),
      observe('w', 6, 'unverifiable'),
      exited('w', 7),
      close(no('children-open', { blockers: [blocker('w', 'outcome-unknown')] }))
    ],
    { ...waitingFor(blocker('w', 'outcome-unknown')), heldWorkspaces: [] }
  ),
  fixture(
    'a failed sibling decides at once and the parent still owes the rest a stop',
    [
      open({ policy: 'fail-fast' }),
      ...start('a'),
      ...start('b'),
      exited('a', 6, 'failed'),
      attach('c', {}, no('parent-not-running'))
    ],
    settling('failed', 'a', blocker('b', 'not-stopped'))
  ),
  fixture(
    'the first result stands while the parent stops the rest',
    [
      open({ policy: 'first-settled' }),
      ...start('a'),
      ...start('b'),
      ...start('kept', { relation: { ...REQUIRED, cancelWithParent: false } }),
      exited('b', 6, 'succeeded'),
      cancel(),
      stopped('a', 51)
    ],
    settling('succeeded', 'b', blocker('kept', 'running'))
  ),
  fixture(
    'after a first result the parent also owes a stop to what the others started',
    [
      open({ policy: 'first-settled' }),
      ...start('a'),
      ...start('b'),
      ...start('b.helper', writer('folder:notes', { parentId: 'b' })),
      exited('a', 6, 'succeeded'),
      exited('b', 7, 'failed')
    ],
    settling('succeeded', 'a', blocker('b.helper', 'not-stopped'))
  ),
  fixture(
    'a failed sibling does not cut short a parent that waits for all',
    [open(), ...start('a'), ...start('b'), exited('a', 6, 'failed'), exited('b', 7, 'succeeded')],
    complete('failed')
  ),
  fixture(
    'delegation refuses a loop, another project and rights its parent lacks',
    [
      open(allowance({ costMicros: 100 })),
      attach(ROOT, {}, no('cycle')),
      attach('x', { projectKey: 'project:other' }, no('cross-project')),
      attach('x', { parentId: 'gone' }, no('parent-unknown')),
      ...start('a'),
      ...start('a.b', { parentId: 'a' }),
      attach('a', { parentId: 'a.b' }, no('cycle')),
      attach('a.c', { parentId: 'a', relation: SHARED, cost: 1 }, no('spend-denied')),
      bind('a', 'session-1'),
      bind('a.b', 'session-1', no('session-taken')),
      cancel({ by: 'a.b', childId: 'a' }, no('cancel-denied')),
      cancel({ by: 'a', childId: 'a.b' })
    ],
    { state: 'open', pendingStops: [blocker('a.b', 'not-stopped')] }
  ),
  fixture(
    'repeated and late events charge an attempt once',
    [
      open(allowance({ costMicros: 100, concurrency: 1 })),
      attach('w', { relation: SHARED, cost: 60 }),
      attach('w', { relation: SHARED, cost: 60 }, replayed('reserved')),
      attach('w', { relation: SHARED, cost: 50 }, no('operation-mismatch')),
      attach('x', { relation: SHARED, cost: 10 }, no('concurrency-limit', { allowanceId: 'loop' })),
      dispatch('w'),
      dispatch('w', no('not-reserved', { attemptState: 'dispatched' })),
      exited('w', 9, 'failed'),
      usage('w', 8, 30, 30, false),
      usage('w', 9, 45, 15),
      usage('w', 8, 30, 0, false),
      exited('w', 9, 'failed', replayed('done')),
      attach(
        'w',
        { relation: SHARED, cost: 56 },
        no('limit-reached', { allowanceId: 'loop', dimension: 'costMicros' }),
        { attempt: 2 }
      ),
      attach('w', { relation: SHARED, cost: 55 }, now('reserved'), { attempt: 2 })
    ],
    {
      budget: {
        allowanceId: 'loop',
        deadlineAt: null,
        spentMicros: 45,
        heldMicros: 55,
        limitMicros: 100,
        remainingMicros: 0,
        remainingIsUpperBound: false,
        concurrency: { used: 1, limit: 1 }
      }
    }
  ),
  fixture(
    'a restart keeps the first deadline and what was spent',
    [
      open(allowance({ costMicros: 100 }, 100)),
      ...start('w', { relation: SHARED, cost: 40 }),
      usage('w', 6, 40, 40),
      exited('w', 7, 'succeeded'),
      resume(2, 90),
      open({ generation: 2, ...allowance({ costMicros: 100 }, 900) }, no('parent-mismatch')),
      open({ generation: 2, ...allowance({ costMicros: 100 }, 100) }, replayed()),
      attach('x', { relation: SHARED, cost: 10 }, no('deadline-passed', { allowanceId: 'loop' }), {
        generation: 2,
        at: 100
      })
    ],
    {
      budget: {
        allowanceId: 'loop',
        deadlineAt: 100,
        spentMicros: 40,
        heldMicros: 0,
        limitMicros: 100,
        remainingMicros: 60,
        remainingIsUpperBound: false,
        concurrency: { used: 0, limit: null }
      }
    }
  ),
  fixture(
    'a launch reported as never sent takes its hold and slot back when its session appears',
    [
      open(allowance({ costMicros: 100, concurrency: 1 })),
      attach('w', writer('folder:notes', { relation: SHARED, cost: 40 })),
      dispatch('w'),
      end('w', 3, 'failed', { proof: 'not-sent' }),
      attach('w', writer('folder:notes', { relation: SHARED, cost: 40 }), now('reserved'), {
        attempt: 2
      }),
      bind('w', 'session-1')
    ],
    {
      ...waitingFor(blocker('w', 'not-started', 2), blocker('w', 'not-stopped')),
      heldWorkspaces: [
        { workspaceId: 'folder:notes', childId: 'w', attempt: 1 },
        { workspaceId: 'folder:notes', childId: 'w', attempt: 2 }
      ],
      budget: {
        allowanceId: 'loop',
        deadlineAt: null,
        spentMicros: null,
        heldMicros: 80,
        limitMicros: 100,
        remainingMicros: 20,
        remainingIsUpperBound: true,
        concurrency: { used: 2, limit: 1 }
      }
    }
  ),
  fixture(
    'a charge after a never sent report takes the slot back, even if its usage was read before',
    [
      open(allowance({ costMicros: 100, concurrency: 1 })),
      attach('w', { relation: SHARED, cost: 40 }),
      dispatch('w'),
      usage('w', 3, 0, 0, false),
      end('w', 4, 'failed', { proof: 'not-sent' }),
      usage('w', 5, 7, 7, false),
      attach('x', { relation: SHARED }, no('concurrency-limit', { allowanceId: 'loop' }))
    ],
    {
      budget: {
        allowanceId: 'loop',
        deadlineAt: null,
        spentMicros: 7,
        heldMicros: 33,
        limitMicros: 100,
        remainingMicros: 60,
        remainingIsUpperBound: true,
        concurrency: { used: 1, limit: 1 }
      }
    }
  ),
  fixture(
    'reading the same total twice says nothing about an unknown earlier cost',
    [
      open(allowance({ costMicros: 100 })),
      ...start('w', { relation: SHARED, cost: 40 }),
      bind('w', 'session-1', ok(), { baselineMicros: null }),
      usage('w', 6, 5000, 0),
      usage('w', 6, 5000, 0),
      exited('w', 8, 'succeeded')
    ],
    {
      budget: {
        allowanceId: 'loop',
        deadlineAt: null,
        spentMicros: null,
        heldMicros: 40,
        limitMicros: 100,
        remainingMicros: 60,
        remainingIsUpperBound: true,
        concurrency: { used: 0, limit: null }
      }
    }
  ),
  fixture(
    'a session with an unknown earlier cost is charged only for its rise and never settles',
    [
      open(allowance({ costMicros: 100 })),
      ...start('w', { relation: SHARED, cost: 40 }),
      bind('w', 'session-1', ok(), { baselineMicros: null }),
      usage('w', 6, 5000, 0, false),
      usage('w', 7, 5007, 7),
      usage('w', 5, 4000, 0, false),
      exited('w', 8, 'succeeded'),
      attach(
        'x',
        { relation: SHARED, cost: 61 },
        no('limit-reached', { allowanceId: 'loop', dimension: 'costMicros' })
      )
    ],
    {
      budget: {
        allowanceId: 'loop',
        deadlineAt: null,
        spentMicros: 7,
        heldMicros: 33,
        limitMicros: 100,
        remainingMicros: 60,
        remainingIsUpperBound: true,
        concurrency: { used: 0, limit: null }
      }
    }
  ),
  fixture(
    'a budget asking for more than children can keep is refused, not ignored',
    [
      open(allowance({ activeMs: 5 }), no('invalid-allowance')),
      open(allowance({ costMicros: 5 }, null, { strict: ['costMicros'] }), no('invalid-allowance')),
      open(allowance({ costMicros: 5 }, null, { parentId: 'run-0' }), no('invalid-allowance')),
      open(allowance({ costMicros: 5 })),
      attach('w', { relation: SHARED, asks: { uses: { resets: 1 } } }, no('invalid-operation')),
      attach(
        'w',
        { relation: SHARED, asks: { pool: 'final', round: 'v:1' } },
        no('invalid-operation')
      )
    ],
    { children: [] }
  )
]
