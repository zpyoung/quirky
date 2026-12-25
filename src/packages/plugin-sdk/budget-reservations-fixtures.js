const ok = (extra = {}) => ({ ok: true, ...extra })
const no = (reason, extra = {}) => ({ ok: false, reason, ...extra })
const reserved = ok({ opState: 'reserved' })
const dispatched = ok({ opState: 'dispatched' })
const settled = ok({ opState: 'settled' })
const uncertain = ok({ opState: 'uncertain' })
const charged = (chargedMicros) => ok({ chargedMicros })
const refusedAt = (reason, dimension, allowanceId = 'loop') =>
  no(reason, { allowanceId, ...(dimension ? { dimension } : {}) })
const unsent = (reason, dimension) => ({ ...refusedAt(reason, dimension), opState: 'reserved' })
const COST = 'costMicros'
const TIME = 'activeMs'

const boundKind = (kind, amount) => (amount === null ? 'none' : kind)

/** `cost` and `ms` are bounds, where null is none. Work is metered unless `metered` is false. */
function operation(opId, options = {}) {
  const { cost = null, ms = null, bounds = 'estimate', ...rest } = options
  return {
    opId,
    digest: `sha:${opId}`,
    allowanceId: 'loop',
    kind: rest.pool === 'final' ? 'evaluator' : 'worker',
    pool: 'work',
    round: null,
    slots: 1,
    uses: {},
    metered: true,
    bound: { costMicros: cost, activeMs: ms },
    boundKind: { costMicros: boundKind(bounds, cost), activeMs: boundKind(bounds, ms) },
    ...rest
  }
}

const open = (limits, extra = {}, outcome = ok()) => [
  {
    type: 'open',
    allowance: { id: 'loop', parentId: null, state: 'open', limits, ...extra }
  },
  outcome
]
const reserve = (opId, options, outcome = reserved, now = 0) => [
  { type: 'reserve', operation: operation(opId, options), now },
  outcome
]
const dispatch = (opId, outcome = dispatched, now = 0) => [{ type: 'dispatch', opId, now }, outcome]
const bind = (opId, sourceKey, baselineMicros = 0, extra = {}, outcome = ok()) => [
  { type: 'bind', opId, sourceKey, baselineMicros, ...extra },
  outcome
]
const observe = (sourceKey, cumulativeMicros, outcome, extra = {}) => [
  { type: 'observe', sourceKey, cumulativeMicros, quality: 'estimated', final: true, ...extra },
  outcome
]
const finish = (opId, outcome = settled, extra = {}) => [
  { type: 'finish', opId, quality: 'estimated', activeMs: 10, ...extra },
  outcome
]
const unmeasured = (opId) => finish(opId, uncertain, { quality: 'unavailable' })
const release = (opId, outcome = ok({ opState: 'released' }), extra = {}) => [
  { type: 'release', opId, ...extra },
  outcome
]
const recover = [{ type: 'recover' }, ok()]
const grant = (grantId, content, outcome = ok()) => [
  { type: 'grant', grantId, allowanceId: 'loop', via: 'cli', now: 1, ...content },
  outcome
]
const limit = (grantId, dimension, from, to, outcome) =>
  grant(grantId, { kind: 'limit', dimension, from, to }, outcome)
const acceptUsage = (grantId, opId, assumedMicros, outcome, extra = {}) =>
  grant(grantId, { kind: 'accept-unmeasured', opId, assumedMicros, ...extra }, outcome)

/** Reserve, send and settle one operation with its own usage source. */
const spend = (opId, options, used, steps = {}) => [
  reserve(opId, options, steps.reserved),
  dispatch(opId, steps.dispatched),
  bind(opId, `session:${opId}`),
  observe(`session:${opId}`, used, charged(used)),
  finish(opId, settled, steps.finish)
]
/** Reserve and send one operation, then lose its usage. */
const lose = (opId, options) => [
  reserve(opId, options),
  dispatch(opId),
  bind(opId, `session:${opId}`),
  unmeasured(opId)
]
const overrun = (state, dimension = COST) =>
  ok({ opState: state, overruns: [{ allowanceId: 'loop', dimension }] })
const finalCheck = (round, options = {}) => ({ pool: 'final', round, ...options })

function fixture(name, steps, summary) {
  return { name, steps: steps.map(([event, outcome]) => ({ event, outcome })), summary }
}

const reserveOf = (amount) => ({ finalReserve: { costMicros: amount } })

/**
 * Data only, so every ledger that adopts the rules runs the same cases. `summary` lists the fields
 * of `summarizeBudget(state, 'loop')` that the case is about.
 */
export const BUDGET_FIXTURES = [
  fixture(
    'two requests race for the last allowance',
    [
      open({ costMicros: 100 }, reserveOf(20)),
      reserve('a', { cost: 80 }),
      reserve('b', { cost: 80 }, refusedAt('limit-reached', COST))
    ],
    { spentMicros: null, heldMicros: 80, remainingMicros: 20 }
  ),
  fixture(
    'exploration cannot take the final-check reserve',
    [
      open({ costMicros: 100 }, reserveOf(20)),
      reserve('big', { cost: 81 }, refusedAt('final-check-reserve', COST)),
      ...spend('w', { cost: 80 }, 80),
      reserve('zero', { cost: 0 }, refusedAt('final-check-reserve', COST)),
      reserve('open-ended', {}, refusedAt('final-check-reserve', COST)),
      ...spend('f', finalCheck('w', { cost: 20 }), 20),
      reserve('second-round', finalCheck('w', { cost: 20 }), refusedAt('limit-reached', COST))
    ],
    { spentMicros: 100, heldMicros: 0, remainingMicros: 0 }
  ),
  fixture(
    'a soft overrun still gets its own final checks',
    [
      open({ costMicros: 100 }, reserveOf(20)),
      ...spend('w', { cost: 80 }, 95),
      ...spend('f', finalCheck('w', { cost: 20 }), 20, {
        reserved: overrun('reserved'),
        dispatched: overrun('dispatched')
      }),
      reserve('w2', { cost: 1 }, refusedAt('limit-reached', COST))
    ],
    { spentMicros: 115, remainingMicros: 0 }
  ),
  fixture(
    'new round names cannot overrun the cap again',
    [
      open({ costMicros: 100 }, reserveOf(20)),
      ...spend('w', { cost: 80 }, 95),
      ...spend('f', finalCheck('w', { cost: 20 }), 20, {
        reserved: overrun('reserved'),
        dispatched: overrun('dispatched')
      }),
      reserve('again', finalCheck('w', { cost: 20 }), refusedAt('limit-reached', COST)),
      reserve('made-up', finalCheck('round-2', { cost: 20 }), no('round-invalid')),
      reserve('of-a-check', finalCheck('f', { cost: 20 }), no('round-invalid'))
    ],
    { spentMicros: 115 }
  ),
  fixture(
    'parallel workers share one overrun reserve',
    [
      open({ costMicros: 100, concurrency: 2 }, reserveOf(20)),
      reserve('w1', { cost: 40 }),
      reserve('w2', { cost: 40 }),
      reserve('early', finalCheck('w1', { cost: 20 }), no('round-invalid')),
      dispatch('w1'),
      dispatch('w2'),
      bind('w1', 's1'),
      bind('w2', 's2'),
      observe('s1', 55, charged(55)),
      observe('s2', 50, charged(50)),
      finish('w1'),
      finish('w2'),
      ...spend('f1', finalCheck('w1', { cost: 20 }), 20, {
        reserved: overrun('reserved'),
        dispatched: overrun('dispatched')
      }),
      reserve('f2', finalCheck('w2', { cost: 20 }), refusedAt('limit-reached', COST))
    ],
    { spentMicros: 125 }
  ),
  fixture(
    'work held before an overrun does not renew the reserve',
    [
      open({ costMicros: 100 }, reserveOf(20)),
      ...spend('w0', { cost: 1 }, 1),
      reserve('w1', { cost: 39 }),
      dispatch('w1'),
      bind('w1', 's1'),
      reserve('f1', finalCheck('w1', { cost: 20 })),
      reserve('w2', { cost: 20 }),
      observe('s1', 99, charged(99)),
      finish('w1'),
      dispatch('f1', overrun('dispatched')),
      reserve('f0', finalCheck('w0', { cost: 20 }), refusedAt('limit-reached', COST))
    ],
    { spentMicros: 100, heldMicros: 40 }
  ),
  fixture(
    'a raised cap that funds new work also funds its final checks',
    [
      open({ costMicros: 100 }, reserveOf(20)),
      ...spend('w', { cost: 80 }, 95),
      ...spend('f', finalCheck('w', { cost: 20 }), 20, {
        reserved: overrun('reserved'),
        dispatched: overrun('dispatched')
      }),
      limit('g1', COST, 100, 200),
      ...spend('w2', { cost: 60 }, 90),
      ...spend('f2', finalCheck('w2', { cost: 20 }), 20, {
        reserved: overrun('reserved'),
        dispatched: overrun('dispatched')
      })
    ],
    { spentMicros: 225, limitMicros: 200 }
  ),
  fixture(
    'a final check needs a bound',
    [
      open({ costMicros: 100 }, reserveOf(20)),
      ...spend('w', { cost: 10 }, 10),
      reserve('f', finalCheck('w'), refusedAt('unbounded', COST))
    ],
    { spentMicros: 10 }
  ),
  fixture(
    'one worker slot is free for its own check once the worker finishes',
    [
      open({ costMicros: 100, concurrency: 1 }, reserveOf(20)),
      reserve('w', { cost: 40 }),
      dispatch('w'),
      reserve(
        'check',
        finalCheck('w', { kind: 'check', metered: false }),
        refusedAt('concurrency-limit')
      ),
      unmeasured('w'),
      reserve('check', finalCheck('w', { kind: 'check', metered: false }))
    ],
    { heldMicros: 40, concurrency: { used: 1, limit: 1 } }
  ),
  fixture(
    'a reserve as large as its cap is a setup error',
    [
      open({ activeMs: 300 }, { finalReserve: { activeMs: 720 } }, no('reserve-exceeds-limit')),
      open({ activeMs: 1000 }, { finalReserve: { activeMs: 300 } }),
      limit('g1', TIME, 1000, 300, no('reserve-exceeds-limit')),
      grant(
        'g2',
        { kind: 'final-reserve', dimension: TIME, from: 300, to: 1000 },
        no('reserve-exceeds-limit')
      )
    ],
    {
      activeMs: { spent: null, held: 0, limit: 1000, remaining: 1000, remainingIsUpperBound: false }
    }
  ),
  fixture(
    'missing price',
    [
      open({ costMicros: 100 }),
      reserve('w', {}),
      dispatch('w'),
      bind('w', 's'),
      observe('s', null, charged(0), { quality: 'unavailable' }),
      unmeasured('w'),
      reserve('w2', { cost: 1 }, refusedAt('usage-unmeasured', COST)),
      acceptUsage('g1', 'w', null),
      reserve('w2', { cost: 1 })
    ],
    { spentMicros: null, heldMicros: 1, quality: 'unavailable', remainingIsUpperBound: true }
  ),
  fixture(
    'an estimate of zero is no bound',
    [
      open({ costMicros: 100 }),
      ...lose('w', { cost: 0 }),
      reserve('w2', { cost: 1 }, refusedAt('usage-unmeasured', COST))
    ],
    { spentMicros: null, heldMicros: null }
  ),
  fixture(
    'work declared free is metered once it has a usage source',
    [
      open({ costMicros: 100 }),
      reserve('check', { kind: 'check', metered: false }),
      dispatch('check'),
      bind('check', 's'),
      observe('s', 5, charged(5), { quality: 'partial' }),
      finish('check', uncertain),
      reserve('w', { cost: 1 }, refusedAt('usage-unmeasured', COST))
    ],
    { spentMicros: 5, quality: 'partial', remainingIsUpperBound: true }
  ),
  fixture(
    'an accepted amount is replaced by the later reading',
    [
      open({ costMicros: 100 }),
      ...lose('w', {}),
      acceptUsage('g1', 'w', 50),
      observe('session:w', 30, charged(30))
    ],
    {
      spentMicros: 30,
      assumedMicros: 0,
      reconciledMicros: 30,
      remainingMicros: 70,
      quality: 'estimated'
    }
  ),
  fixture(
    'an accepted amount stands until usage is complete',
    [
      open({ costMicros: 100 }),
      ...lose('w', {}),
      acceptUsage('g1', 'w', 50),
      observe('session:w', 30, charged(30), { quality: 'partial', final: false }),
      acceptUsage('g2', 'w', 0, no('not-uncertain'))
    ],
    { spentMicros: 50, assumedMicros: 20, quality: 'partial', remainingIsUpperBound: true }
  ),
  fixture(
    'usage cannot be accepted while the work runs',
    [
      open({ costMicros: 100 }),
      reserve('w', {}),
      dispatch('w'),
      acceptUsage('g1', 'w', null, no('not-uncertain')),
      reserve('w2', {}, refusedAt('usage-unmeasured', COST))
    ],
    { spentMicros: null, heldMicros: null, remainingMicros: null }
  ),
  fixture(
    'a hard cap needs an enforced bound and a full accepted amount',
    [
      open({ costMicros: 100 }, { strict: [COST] }),
      reserve('soft', { cost: 10 }, refusedAt('unbounded', COST)),
      reserve('w', { cost: 90, ms: 5, bounds: 'enforced' }),
      dispatch('w'),
      bind('w', 's'),
      unmeasured('w'),
      acceptUsage('g1', 'w', null, no('assumption-required', { dimension: COST })),
      acceptUsage('g1', 'w', 89, no('assumption-required', { dimension: COST })),
      acceptUsage('g1', 'w', 90),
      reserve('w2', { cost: 11, bounds: 'enforced' }, refusedAt('limit-reached', COST))
    ],
    { spentMicros: 90, assumedMicros: 90, remainingMicros: 10 }
  ),
  fixture(
    'a hard cap refuses the overrun exception',
    [
      open({ costMicros: 100 }, { strict: [COST], ...reserveOf(20) }),
      ...spend('w', { cost: 80, bounds: 'enforced' }, 85),
      reserve(
        'f',
        finalCheck('w', { cost: 20, bounds: 'enforced' }),
        refusedAt('limit-reached', COST)
      ),
      reserve('f2', finalCheck('w', { cost: 15, bounds: 'enforced' }))
    ],
    { spentMicros: 85, heldMicros: 15 }
  ),
  fixture(
    'cancelled referee',
    [open({ costMicros: 100 }), ...lose('referee', { kind: 'referee', cost: 10 })],
    { spentMicros: null, heldMicros: 10, remainingMicros: 90, quality: 'unavailable' }
  ),
  fixture(
    'retry after a crash with late and repeated usage',
    [
      open({ costMicros: 100, iterations: 1 }),
      reserve('i1:a0', { cost: 40, uses: { iterations: 1 } }),
      dispatch('i1:a0'),
      bind('i1:a0', 's1'),
      recover,
      reserve(
        'i1:a0',
        { cost: 40, uses: { iterations: 1 } },
        ok({ replayed: true, opState: 'uncertain' })
      ),
      dispatch('i1:a0', no('not-reserved', { opState: 'uncertain' })),
      reserve('i2:a0', { cost: 1, uses: { iterations: 1 } }, refusedAt('iterations-limit')),
      reserve('i1:a1', { kind: 'retry', cost: 40 }),
      dispatch('i1:a1'),
      bind('i1:a1', 's2'),
      observe('s1', 30, charged(30)),
      observe('s1', 30, charged(0)),
      observe('s1', 12, charged(0)),
      observe('s2', 12, charged(12)),
      finish('i1:a1'),
      finish('i1:a0')
    ],
    {
      spentMicros: 42,
      heldMicros: 0,
      reconciledMicros: 30,
      iterations: { used: 1, limit: 1 },
      counts: { reported: 0, estimated: 2, partial: 0, unavailable: 0 }
    }
  ),
  fixture(
    'a crash before the send gives the hold back',
    [
      open({ costMicros: 100, iterations: 1 }),
      reserve('a', { cost: 60, uses: { iterations: 1 } }),
      recover,
      reserve('b', { cost: 90, uses: { iterations: 1 } })
    ],
    { heldMicros: 90, iterations: { used: 1, limit: 1 } }
  ),
  fixture(
    'of three siblings, a restart returns the unsent and the last share is granted once',
    [
      open({ costMicros: 100, iterations: 3, concurrency: 3 }, reserveOf(10)),
      reserve('a', { cost: 30, uses: { iterations: 1 } }),
      reserve('b', { cost: 30, uses: { iterations: 1 } }),
      reserve('c', { cost: 30, uses: { iterations: 1 } }),
      dispatch('a'),
      bind('a', 's'),
      recover,
      dispatch('b', no('not-reserved', { opState: 'released' })),
      reserve('d', { cost: 60, uses: { iterations: 1 } }),
      reserve('e', { cost: 30, uses: { iterations: 1 } }, refusedAt('limit-reached', COST)),
      observe('s', 5, charged(5)),
      reserve('e', { cost: 25, uses: { iterations: 1 } }),
      reserve('f', { cost: 1 }, refusedAt('final-check-reserve', COST))
    ],
    { spentMicros: 5, heldMicros: 85, iterations: { used: 3, limit: 3 } }
  ),
  fixture(
    'a release after the send needs proof, and an ID is not reusable',
    [
      open({ costMicros: 100 }),
      reserve('a', { cost: 90 }),
      dispatch('a'),
      release('a', no('already-dispatched', { opState: 'dispatched' })),
      release('a', undefined, { proof: 'not-sent' }),
      reserve('a', { cost: 90 }, ok({ replayed: true, opState: 'released' })),
      reserve('a', { cost: 9 }, no('operation-mismatch', { opState: 'released' }))
    ],
    { heldMicros: 0, remainingMicros: 100 }
  ),
  fixture(
    'usage on a released operation is still charged',
    [
      open({ costMicros: 100, iterations: 1 }),
      reserve('a', { cost: 40, uses: { iterations: 1 } }),
      dispatch('a'),
      bind('a', 's'),
      release('a', undefined, { proof: 'not-sent' }),
      observe('s', 25, charged(25)),
      reserve('b', { cost: 1, uses: { iterations: 1 } }, refusedAt('iterations-limit'))
    ],
    { spentMicros: 25, iterations: { used: 1, limit: 1 } }
  ),
  fixture(
    'a session found after the work ended is still charged',
    [
      open({ costMicros: 200 }),
      ...spend('settled', { cost: 60 }, 5),
      bind('settled', 'late-1'),
      reserve('w', { cost: 146 }, refusedAt('limit-reached', COST)),
      observe('late-1', 40, charged(40)),
      reserve('accepted', { cost: 10 }),
      dispatch('accepted'),
      unmeasured('accepted'),
      acceptUsage('g1', 'accepted', 10),
      bind('accepted', 'late-2'),
      observe('late-2', 70, charged(70)),
      reserve('released', { cost: 10 }),
      dispatch('released'),
      release('released', undefined, { proof: 'not-sent' }),
      bind('released', 'late-3'),
      observe('late-3', 15, charged(15)),
      reserve('w', { cost: 71 }, refusedAt('limit-reached', COST))
    ],
    { spentMicros: 130, assumedMicros: 0, heldMicros: 0 }
  ),
  fixture(
    'a session found after a release holds its bound again',
    [
      open({ costMicros: 100 }, { strict: [COST] }),
      reserve('a', { cost: 90, bounds: 'enforced' }),
      dispatch('a'),
      release('a', undefined, { proof: 'not-sent' }),
      bind('a', 's'),
      reserve('b', { cost: 100, bounds: 'enforced' }, refusedAt('limit-reached', COST))
    ],
    { spentMicros: null, heldMicros: 90, remainingMicros: 10, remainingIsUpperBound: true }
  ),
  fixture(
    'a late bind of earlier work measures nothing for the work after it',
    [
      open({ costMicros: 100 }),
      reserve('a1', { cost: 20 }),
      reserve('a2', { cost: 20 }),
      dispatch('a1'),
      dispatch('a2'),
      recover,
      reserve('b', { cost: 60 }),
      dispatch('b'),
      bind('b', 's'),
      bind('a1', 's', 0, { baselineQuality: 'estimated' }),
      unmeasured('b'),
      bind('a2', 's', 5, { baselineQuality: 'estimated' }, charged(5)),
      reserve('c', { cost: 1 }, refusedAt('limit-reached', COST)),
      observe('s', 25, charged(20))
    ],
    {
      spentMicros: 25,
      heldMicros: 40,
      counts: { reported: 0, estimated: 1, partial: 0, unavailable: 2 }
    }
  ),
  fixture(
    'delayed billing in a continued session goes to the earlier operation',
    [
      open({ costMicros: 100 }),
      reserve('a', { cost: 10 }),
      dispatch('a'),
      bind('a', 's'),
      observe('s', 10, charged(10)),
      finish('a'),
      reserve('b', { cost: 10 }),
      dispatch('b'),
      bind('b', 's', 14, { baselineQuality: 'estimated' }, charged(4)),
      observe('s', 16, charged(2), { opId: 'a' }),
      // A repeat of the earlier turn can't measure this one as free.
      observe('s', 16, charged(0)),
      observe('s', 18, charged(2)),
      unmeasured('b'),
      reserve('c', { cost: 75 }, refusedAt('limit-reached', COST)),
      observe('s', 22, charged(4))
    ],
    { spentMicros: 22, heldMicros: 0, quality: 'estimated' }
  ),
  fixture(
    'an unknown baseline never charges the whole session or counts as measured',
    [
      open({ costMicros: 100 }),
      reserve('a', {}),
      dispatch('a'),
      bind('a', 's', null),
      observe('s', 5000, charged(0)),
      finish('a', uncertain),
      reserve('b', { cost: 1 }, refusedAt('usage-unmeasured', COST)),
      observe('s', 5007, charged(7))
    ],
    { spentMicros: 7, heldMicros: null, remainingMicros: null, quality: 'partial' }
  ),
  fixture(
    'a repeated first reading after an unknown baseline does not make the cost zero',
    [
      open({ costMicros: 100 }),
      reserve('a', { cost: 90 }),
      dispatch('a'),
      bind('a', 's', null),
      observe('s', 40, charged(0), { opId: 'a', final: false }),
      observe('s', 40, charged(0), { opId: 'a', final: false })
    ],
    { spentMicros: null, heldMicros: 90, remainingIsUpperBound: true }
  ),
  fixture(
    'every session of one operation must be measured',
    [
      open({ costMicros: 100 }),
      reserve('a', { cost: 50 }),
      dispatch('a'),
      bind('a', 's1'),
      bind('a', 's2'),
      observe('s1', 20, charged(20)),
      finish('a', uncertain)
    ],
    { spentMicros: 20, heldMicros: 30, quality: 'partial' }
  ),
  fixture(
    'an operation can be measured as free only by name',
    [
      open({ costMicros: 100 }),
      ...lose('w', { cost: 50 }),
      observe('session:w', 0, charged(0)),
      reserve('w2', { cost: 51 }, refusedAt('limit-reached', COST)),
      observe('session:w', 0, charged(0), { opId: 'w', quality: 'reported' }),
      reserve('w2', { cost: 100 })
    ],
    { spentMicros: 0, heldMicros: 100, quality: 'reported' }
  ),
  fixture(
    'after a late reading, holds are sent in order until the cap is reached',
    [
      open({ costMicros: 100 }),
      reserve('a', { cost: 20 }),
      dispatch('a'),
      bind('a', 's'),
      reserve('b', { cost: 40 }),
      reserve('c', { cost: 40 }),
      observe('s', 50, charged(50), { final: false }),
      dispatch('b'),
      dispatch('c', unsent('limit-reached', COST)),
      release('c')
    ],
    { spentMicros: 50, heldMicros: 40 }
  ),
  fixture(
    'a hold made before the deadline cannot be sent after it',
    [
      open({ costMicros: 100 }, { deadlineAt: 5 }),
      reserve('a', { cost: 10 }, reserved, 4),
      dispatch('a', unsent('deadline-passed'), 5),
      reserve('b', { cost: 10 }, refusedAt('deadline-passed'), 5),
      release('a')
    ],
    { heldMicros: 0 }
  ),
  fixture(
    'unknown active time blocks a time cap until it is known',
    [
      open({ activeMs: 1000 }, { finalReserve: { activeMs: 300 } }),
      reserve('w', { ms: 700, bounds: 'enforced' }),
      dispatch('w'),
      bind('w', 's'),
      recover,
      observe('s', 5, charged(5)),
      reserve('w2', { ms: 1 }, refusedAt('final-check-reserve', TIME)),
      finish('w', settled, { activeMs: 200 }),
      reserve('w2', { ms: 500 })
    ],
    {
      activeMs: { spent: 200, held: 500, limit: 1000, remaining: 300, remainingIsUpperBound: false }
    }
  ),
  fixture(
    'active time nobody measured can be accepted, then corrected',
    [
      open({ activeMs: 1000 }, { strict: [TIME] }),
      reserve('w', { ms: 600, bounds: 'enforced' }),
      dispatch('w'),
      bind('w', 's'),
      recover,
      observe('s', 5, charged(5)),
      acceptUsage('g1', 'w', null, no('assumption-required', { dimension: TIME })),
      acceptUsage('g1', 'w', null, ok(), { assumedActiveMs: 600 }),
      reserve('w2', { ms: 500, bounds: 'enforced' }, refusedAt('limit-reached', TIME)),
      finish('w', settled, { activeMs: 450 }),
      reserve('w2', { ms: 500, bounds: 'enforced' })
    ],
    {
      activeMs: { spent: 450, held: 500, limit: 1000, remaining: 50, remainingIsUpperBound: false }
    }
  ),
  fixture(
    'nested work stopped with late, repeated usage',
    [
      open({ costMicros: 100 }),
      [
        {
          type: 'open',
          allowance: { id: 'pipeline', parentId: 'loop', state: 'open', limits: { costMicros: 60 } }
        },
        ok()
      ],
      reserve('run', { allowanceId: 'pipeline', kind: 'nested-run', cost: 60 }),
      dispatch('run'),
      bind('run', 'pi-run'),
      reserve(
        'run-2',
        { allowanceId: 'pipeline', cost: 1 },
        refusedAt('limit-reached', COST, 'pipeline')
      ),
      reserve('fix', { kind: 'correction', cost: 41 }, refusedAt('limit-reached', COST)),
      reserve('correction', { kind: 'correction', cost: 40 }),
      dispatch('correction'),
      bind('correction', 'pi-correction'),
      [{ type: 'close', allowanceId: 'loop' }, ok()],
      unmeasured('run'),
      unmeasured('correction'),
      observe('pi-run', 33, charged(33), { quality: 'reported' }),
      observe('pi-run', 33, charged(0), { quality: 'reported' }),
      observe('pi-correction', 7, charged(7), { quality: 'reported' }),
      reserve('replacement', { cost: 1 }, refusedAt('allowance-closed')),
      reserve('nested', { allowanceId: 'pipeline', cost: 1 }, refusedAt('allowance-closed'))
    ],
    { spentMicros: 40, reconciledMicros: 40, heldMicros: 0, quality: 'reported' }
  ),
  fixture(
    'a fresh session spends a reset and gives nothing back',
    [
      open({ costMicros: 100, resets: 1 }),
      ...spend('a', { cost: 60 }, 60),
      open({ costMicros: 100, resets: 1 }, {}, ok({ replayed: true })),
      open({ costMicros: 100, resets: 2 }, {}, no('allowance-mismatch', { allowanceId: 'loop' })),
      reserve('b', { cost: 10, kind: 'reset', uses: { resets: 1 } }),
      dispatch('b'),
      reserve('c', { cost: 10, kind: 'reset', uses: { resets: 1 } }, refusedAt('resets-limit'))
    ],
    { spentMicros: 60, heldMicros: 10, resets: { used: 1, limit: 1 } }
  ),
  fixture(
    'lowering and raising a cap are both recorded',
    [
      open({ costMicros: 100 }, { strict: [COST], ...reserveOf(20) }),
      ...spend('a', { cost: 50, bounds: 'enforced' }, 50),
      reserve('held', { cost: 30, bounds: 'enforced' }),
      limit('g1', COST, 100, 60),
      dispatch('held', unsent('limit-reached', COST)),
      release('held'),
      limit('g2', COST, 100, 200, no('grant-conflict')),
      limit('g2', COST, 60, 200),
      limit('g2', COST, 60, 200, ok({ replayed: true })),
      limit('g2', COST, 60, 300, no('grant-mismatch')),
      limit('g3', COST, 200, null, no('strict-without-limit')),
      grant('g4', { kind: 'strict', dimension: COST, from: true, to: false }),
      grant('g5', { kind: 'final-reserve', dimension: COST, from: 20, to: null }),
      limit('g6', COST, 200, null),
      grant('g7', { kind: 'deadline', from: null, to: 900 })
    ],
    { spentMicros: 50, limitMicros: null, remainingMicros: null }
  ),
  fixture(
    'quality kinds stay apart',
    [
      open({}),
      ...spend('estimated', {}, 5),
      reserve('reported', {}),
      dispatch('reported'),
      bind('reported', 'r'),
      observe('r', 3, charged(3), { quality: 'reported' }),
      finish('reported', settled, { quality: 'reported' }),
      reserve('partial', {}),
      dispatch('partial'),
      bind('partial', 'p'),
      observe('p', 2, charged(2), { quality: 'partial' }),
      finish('partial', uncertain),
      ...lose('unavailable', {}),
      reserve('shell', { kind: 'check', metered: false }),
      dispatch('shell'),
      finish('shell', settled, { quality: 'unavailable' })
    ],
    {
      spentMicros: 10,
      quality: 'partial',
      counts: { reported: 1, estimated: 1, partial: 1, unavailable: 1 },
      remainingIsUpperBound: true
    }
  )
]
