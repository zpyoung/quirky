const sizes = { quality: 'percent', cost: 'usd', time: 'minutes' }
const point = (value, unit, uncertainty = null) => ({
  value,
  unit,
  uncertainty,
  samples: null,
  reason: value === null ? 'not_measured' : null,
  evidence: []
})
const metric = (id, direction, overrides = {}) => ({
  id,
  unit: sizes[id],
  direction,
  tolerance: 0,
  limit: null,
  ...overrides
})
const recall = metric('quality', 'maximize')
const cost = metric('cost', 'minimize')
const time = metric('time', 'minimize')
const basis = { objective: 'r1', dataset: 'd1', environment: 'e1' }

const comparison = (overrides = {}) => ({
  version: 1,
  id: 'trade-offs',
  revision: 'r1',
  basis,
  constraints: ['tests'],
  metrics: [recall, cost, time],
  uncertainty: 'supported-only',
  ...overrides
})
const candidate = (id, [quality, usd, minutes], overrides = {}) => ({
  version: 1,
  id,
  parentId: null,
  withdrawn: null,
  basis,
  constraints: [{ id: 'tests', status: 'passed', reason: null }],
  ...overrides,
  metrics: {
    quality: point(quality, 'percent'),
    cost: point(usd, 'usd'),
    time: point(minutes, 'minutes'),
    ...overrides.metrics
  }
})

const A = candidate('a', [98, 4.5, 12])
const B = candidate('b', [95, 1.2, 5])
const C = candidate('c', [88, 0.3, 1])
const D = candidate('d', [92, 2, 8])
const fixture = (name, standings, reasons, candidates, overrides) => ({
  name,
  comparison: comparison(overrides),
  candidates,
  standings,
  reasons
})
const qualityAndTime = { metrics: [recall, time] }
const because = (code, subject = null) => ({ code, subject })

/** Data only, so every consumer runs the same cases. `reasons` lists only the rows with one. */
export const OBJECTIVE_COMPARISON_FIXTURES = [
  fixture(
    'keeps A, B and C and drops D, which B beats on every metric',
    { a: 'frontier', b: 'frontier', c: 'frontier', d: 'dominated' },
    { d: [because('dominated_by', 'b')] },
    [A, B, C, D]
  ),
  fixture(
    'a 90 percent recall floor removes C before comparison',
    { a: 'frontier', b: 'frontier', c: 'infeasible', d: 'dominated' },
    { c: [because('limit_failed', 'quality')], d: [because('dominated_by', 'b')] },
    [A, B, C, D],
    { metrics: [{ ...recall, limit: 90 }, cost, time] }
  ),
  fixture(
    'three checkpoints trade quality for time and a fourth loses on both',
    { slow: 'frontier', middle: 'frontier', fast: 'frontier', worse: 'dominated' },
    { worse: [because('dominated_by', 'slow'), because('dominated_by', 'middle')] },
    [
      candidate('slow', [9, null, 30]),
      candidate('middle', [7, null, 15]),
      candidate('fast', [5, null, 5]),
      candidate('worse', [6, null, 40])
    ],
    qualityAndTime
  ),
  fixture('an exact tie keeps both', { b: 'frontier', twin: 'frontier' }, {}, [
    B,
    { ...B, id: 'twin' }
  ]),
  fixture(
    'a difference inside the tolerance is not an improvement',
    { b: 'frontier', close: 'frontier' },
    {},
    [B, candidate('close', [95.4, 1.2, 5])],
    { metrics: [{ ...recall, tolerance: 0.5 }, cost, time] }
  ),
  fixture(
    'a difference equal to the tolerance is still a tie despite binary rounding',
    { low: 'frontier', high: 'frontier' },
    {},
    [candidate('low', [0.2, 1, 1]), candidate('high', [0.30000000000000004, 1, 1])],
    { metrics: [{ ...recall, tolerance: 0.1 }, cost, time] }
  ),
  fixture(
    'unknown spend is neither zero nor an exclusion',
    { b: 'frontier', unpriced: 'inconclusive' },
    { unpriced: [because('metric_unknown', 'cost')] },
    [B, candidate('unpriced', [90, null, 9])]
  ),
  fixture(
    'unknown spend cannot meet a spend limit',
    { b: 'frontier', unpriced: 'inconclusive' },
    { unpriced: [because('limit_unknown', 'cost'), because('metric_unknown', 'cost')] },
    [B, candidate('unpriced', [99, null, 1])],
    { metrics: [recall, { ...cost, limit: 5 }, time] }
  ),
  fixture(
    'a partial cost is a lower bound that can lose but never win',
    { b: 'frontier', cheap: 'frontier', costly: 'dominated' },
    { costly: [because('dominated_by', 'b')] },
    [
      B,
      candidate('cheap', [95, null, 5], {
        metrics: { cost: point(0.1, 'usd', { low: 0.1, high: null }) }
      }),
      candidate('costly', [95, null, 5], {
        metrics: { cost: point(3, 'usd', { low: 3, high: null }) }
      })
    ]
  ),
  fixture('overlapping noise excludes nobody', { b: 'frontier', noisy: 'frontier' }, {}, [
    B,
    candidate('noisy', [null, 1.2, 5], {
      metrics: { quality: point(93, 'percent', { low: 89, high: 97 }) }
    })
  ]),
  fixture(
    'separated noise supports an exclusion',
    { b: 'frontier', noisy: 'dominated' },
    { noisy: [because('dominated_by', 'b')] },
    [
      B,
      candidate('noisy', [null, 1.2, 5], {
        metrics: { quality: point(90, 'percent', { low: 88, high: 92 }) }
      })
    ]
  ),
  fixture(
    'noise that straddles a floor is not a pass',
    { b: 'frontier', noisy: 'inconclusive' },
    { noisy: [because('limit_unknown', 'quality')] },
    [
      B,
      candidate('noisy', [null, 0.1, 1], {
        metrics: { quality: point(92, 'percent', { low: 88, high: 96 }) }
      })
    ],
    { metrics: [{ ...recall, limit: 90 }, cost, time] }
  ),
  fixture(
    'a huge upper bound does not lift a value over a floor',
    { b: 'frontier', vague: 'inconclusive' },
    { vague: [because('limit_unknown', 'quality')] },
    [
      B,
      candidate('vague', [null, 0.1, 1], {
        metrics: { quality: point(50, 'percent', { low: 5, high: 1e300 }) }
      })
    ],
    { metrics: [{ ...recall, limit: 90 }, cost, time] }
  ),
  fixture(
    'a huge upper bound does not make a possibly worse value count as no worse',
    { b: 'frontier', vague: 'frontier' },
    {},
    [
      B,
      candidate('vague', [null, 0.1, 1], {
        metrics: { quality: point(50, 'percent', { low: 5, high: 1e300 }) }
      })
    ]
  ),
  fixture(
    'a failed check disqualifies the best and cheapest candidate',
    { b: 'frontier', winner: 'infeasible' },
    { winner: [because('constraint_failed', 'tests')] },
    [
      B,
      candidate('winner', [100, 0.01, 0.1], {
        constraints: [{ id: 'tests', status: 'failed', reason: null }]
      })
    ]
  ),
  fixture(
    'a constraint added later leaves older evidence inconclusive',
    { b: 'inconclusive', checked: 'frontier' },
    { b: [because('constraint_unknown', 'security')] },
    [
      B,
      candidate('checked', [90, 2, 9], {
        constraints: [
          { id: 'tests', status: 'passed', reason: null },
          { id: 'security', status: 'passed', reason: null }
        ]
      })
    ],
    { constraints: ['tests', 'security'] }
  ),
  fixture(
    'another cohort or an unrecorded one is not comparable',
    { b: 'frontier', other: 'not-comparable', unrecorded: 'not-comparable' },
    {
      other: [because('basis_mismatch', 'dataset')],
      unrecorded: [because('basis_unknown', 'environment')]
    },
    [
      B,
      candidate('other', [100, 0, 0], { basis: { ...basis, dataset: 'd0' } }),
      candidate('unrecorded', [100, 0, 0], { basis: { ...basis, environment: null } })
    ]
  ),
  fixture(
    'a withdrawn checkpoint stops excluding what it beat',
    { b: 'withdrawn', d: 'frontier' },
    { b: [because('withdrawn', 'artifact_revoked')] },
    [{ ...B, withdrawn: 'artifact_revoked' }, D]
  ),
  fixture(
    'a measurement in another unit is not compared',
    { b: 'frontier', seconds: 'inconclusive' },
    { seconds: [because('metric_unit_mismatch', 'time')] },
    [B, candidate('seconds', [95, 1.2, null], { metrics: { time: point(1, 'seconds') } })]
  ),
  fixture(
    'tolerances that dominate in a circle keep the whole circle',
    { x: 'frontier', y: 'frontier', z: 'frontier', w: 'dominated' },
    {
      x: [because('tolerance_cycle')],
      y: [because('tolerance_cycle')],
      z: [because('tolerance_cycle')],
      w: [because('dominated_by', 'x'), because('dominated_by', 'y'), because('dominated_by', 'z')]
    },
    [
      candidate('x', [0, -1.8, -0.9]),
      candidate('y', [0.9, 0, -1.8]),
      candidate('z', [1.8, -0.9, 0]),
      candidate('w', [-5, 5, 5])
    ],
    {
      metrics: [
        { ...recall, tolerance: 1 },
        { ...cost, tolerance: 1 },
        { ...time, tolerance: 1 }
      ]
    }
  ),
  fixture('one candidate stands alone', { b: 'frontier' }, {}, [B]),
  fixture(
    'a newer candidate format is reported, not guessed',
    { b: 'frontier', next: 'unreadable' },
    { next: [because('unsupported_version')] },
    [B, { ...A, id: 'next', version: 2 }]
  )
]

const ask = { mode: 'ask', order: [], chosenId: null, incumbentId: null }
const byQuality = { ...ask, mode: 'order', order: ['quality'] }
const unpriced = candidate('unpriced', [90, null, 9])
const noisy = candidate('noisy', [null, 0.1, 9], {
  metrics: { quality: point(94, 'percent', { low: 90, high: 98 }) }
})
const selected = (id, reason) => ({ kind: 'selected', id, reason })
const asked = (reason, options) => ({ kind: 'ask', reason, options })
const selection = (name, candidates, policy, expected, overrides) => ({
  name,
  comparison: comparison(overrides),
  candidates,
  policy,
  expected
})

export const CANDIDATE_SELECTION_FIXTURES = [
  selection(
    'asks when nothing authorizes a choice',
    [A, B, C, D],
    ask,
    asked('choice_not_authorized', ['a', 'b', 'c'])
  ),
  selection(
    'uses the configured order among valid candidates',
    [A, B, C, D],
    byQuality,
    selected('a', 'configured_order')
  ),
  selection(
    'a tie on the first metric moves to the next one',
    [A, candidate('level', [98, 9, 2])],
    { ...byQuality, order: ['quality', 'cost'] },
    selected('a', 'configured_order')
  ),
  selection(
    'overlapping noise on the first metric does not pass the choice to the next one',
    [B, noisy],
    { ...byQuality, order: ['quality', 'cost'] },
    asked('order_unresolved', ['b', 'noisy'])
  ),
  selection(
    'keeps a user choice that is still valid',
    [A, B, C, D],
    { ...byQuality, chosenId: 'd' },
    selected('d', 'user_choice')
  ),
  selection(
    'asks again when the user choice was withdrawn',
    [{ ...A, withdrawn: 'artifact_revoked' }, B, C],
    { ...byQuality, chosenId: 'a' },
    asked('choice_no_longer_valid', ['b', 'c'])
  ),
  selection(
    'asks again when the user choice lacks a constraint added later',
    [
      A,
      { ...B, constraints: [...B.constraints, { id: 'security', status: 'passed', reason: null }] }
    ],
    { ...ask, chosenId: 'a' },
    asked('choice_no_longer_valid', ['b']),
    { constraints: ['tests', 'security'] }
  ),
  selection(
    'keeps the incumbent among equivalent results',
    [B, { ...B, id: 'twin' }],
    { ...ask, incumbentId: 'twin' },
    selected('twin', 'equivalent')
  ),
  selection('takes a sole survivor', [B, D], ask, selected('b', 'only_candidate')),
  selection(
    'unknown spend does not make the other candidate the only one',
    [B, unpriced],
    ask,
    asked('choice_not_authorized', ['b', 'unpriced'])
  ),
  selection(
    'an order that needs no missing value may still choose',
    [B, unpriced],
    byQuality,
    selected('b', 'configured_order')
  ),
  selection(
    'an order cannot choose on a missing value',
    [B, unpriced],
    { ...byQuality, order: ['cost'] },
    asked('order_unresolved', ['b', 'unpriced'])
  ),
  selection(
    'an order does not pick a candidate with a missing value by itself',
    [B, { ...unpriced, metrics: { ...unpriced.metrics, quality: point(99, 'percent') } }],
    byQuality,
    asked('order_unresolved', ['b', 'unpriced'])
  ),
  selection(
    'the user may pick a candidate that only lacks an unlimited metric',
    [B, unpriced],
    { ...ask, chosenId: 'unpriced' },
    selected('unpriced', 'user_choice')
  ),
  selection('selects nothing when nothing is eligible', [{ ...B, constraints: [] }], ask, {
    kind: 'none',
    reason: 'no_eligible_candidate'
  })
]
