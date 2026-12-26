const AT = 1_700_000_000_000
const FAILURE = {
  build: 'b0'.repeat(32),
  parser: 'a1'.repeat(32),
  lexer: 'c2'.repeat(32),
  score: 'd3'.repeat(32)
}
const limit = (most, spent) => ({ limit: most, spent })

/** Attempts named `1`, `2` and so on, each changing files and still failing the same check. */
function attempts(...entries) {
  return entries.map((entry, index) => ({
    attempt: String(index + 1),
    input: `tree:${index + 1}`,
    changed: true,
    approach: null,
    progress: 'none',
    failure: FAILURE.parser,
    checks: { passed: 0, total: 1 },
    checkpoint: null,
    ...entry
  }))
}

function input(list, rest = {}) {
  return {
    version: 1,
    at: AT,
    subject: 'example:work',
    objective: 'goal:1',
    attempts: list,
    approaches: null,
    interventions: [],
    restorable: null,
    waiting: null,
    remaining: { passed: 0, total: 1 },
    elapsedMs: 600_000,
    allowance: {
      attempts: limit(10, list.length),
      activeMs: limit(null, 600_000),
      costUsd: limit(5, 1.5)
    },
    ...rest
  }
}

const parser = { approach: 'parser' }
const lexer = { approach: 'lexer' }
const repeatedFailures = attempts(parser, parser, parser)
const alternating = attempts(parser, lexer, parser, lexer)
const named = (list) => list.map(({ attempt, approach }) => ({ attempt, approach }))
const signal = (overrides = {}) => ({
  version: 1,
  pattern: 'identical-failure-retry',
  subject: 'example:work',
  objective: 'goal:1',
  status: 'open',
  confidence: 0.9,
  evidence: ['e1', 'e2', 'e3'],
  attempts: ['1', '2', '3'],
  count: 3,
  ...overrides
})
const changingFailures = input(
  attempts(
    { approach: 'parser', failure: FAILURE.build },
    { approach: 'parser', failure: FAILURE.lexer },
    { approach: 'parser', failure: FAILURE.score }
  )
)
const worse = { progress: 'worse', failure: FAILURE.score, checks: null }

export const REFEREE_FIXTURES = [
  {
    name: 'leaves setup alone, however often the build fails',
    input: input(
      attempts(
        { progress: 'unknown', failure: null, checks: null },
        { progress: 'unknown', failure: null, checks: null },
        { failure: FAILURE.build },
        { failure: FAILURE.build }
      )
    ),
    expected: {
      action: 'continue',
      reason: 'still_exploring',
      confidence: 0.5,
      evidence: ['3', '4']
    }
  },
  {
    name: 'lets new work go on while its metric is worse for now',
    input: input(
      attempts(
        { ...worse, progress: 'gain', approach: 'cache', checkpoint: '1' },
        { ...worse, approach: 'index' },
        { ...worse, approach: 'storage' },
        { ...worse, approach: 'schema' }
      ),
      { restorable: '1' }
    ),
    expected: { action: 'continue', reason: 'novel_work', confidence: 0.7, evidence: ['4'] }
  },
  {
    name: 'lets a slow rewrite go on while its failures keep changing',
    input: input(
      attempts(
        { ...parser, failure: FAILURE.build },
        { ...parser, failure: FAILURE.lexer },
        { ...parser, failure: FAILURE.score },
        { ...parser, failure: FAILURE.parser }
      )
    ),
    expected: { action: 'continue', reason: 'results_changing', confidence: 0.7, evidence: ['4'] }
  },
  {
    name: 'resets superficial edits whose gains stay below the threshold',
    input: input(
      attempts(
        { ...parser, progress: 'small-gain', failure: FAILURE.score, checks: null },
        { ...parser, progress: 'small-gain', failure: FAILURE.score, checks: null },
        { ...parser, progress: 'small-gain', failure: FAILURE.score, checks: null }
      )
    ),
    expected: {
      action: 'reset',
      reason: 'gains_too_small',
      confidence: 0.9,
      evidence: ['1', '2', '3']
    }
  },
  {
    name: 'does not call one repeat a stall',
    input: input(attempts(parser, lexer, parser)),
    expected: { action: 'continue', reason: 'repeated_once', confidence: 0.5, evidence: ['3'] }
  },
  {
    name: 'resets a worker that alternates between failed approaches',
    input: input(alternating),
    expected: {
      action: 'reset',
      reason: 'alternating_approaches',
      confidence: 0.9,
      evidence: ['1', '2', '3', '4']
    }
  },
  {
    name: 'tries recorded alternatives side by side instead',
    input: input(alternating, { approaches: named(alternating) }),
    expected: {
      action: 'explore',
      reason: 'alternating_approaches',
      confidence: 0.9,
      evidence: ['1', '2', '3', '4']
    }
  },
  {
    name: 'waits for something outside the work, however often it failed',
    input: input(repeatedFailures, { waiting: { on: 'usage-limit', until: AT + 120_000 } }),
    expected: {
      action: 'wait',
      reason: 'external_wait',
      confidence: 1,
      evidence: ['3'],
      wake: { on: 'usage-limit', at: AT + 120_000 }
    }
  },
  {
    name: 'resets repeated verified failures',
    input: input(repeatedFailures),
    expected: {
      action: 'reset',
      reason: 'approach_repeated',
      confidence: 0.9,
      evidence: ['1', '2', '3']
    }
  },
  {
    name: 'is less sure when nobody knows what each attempt worked on',
    input: input(attempts({}, {}, {})),
    expected: {
      action: 'reset',
      reason: 'approach_repeated',
      confidence: 0.6,
      evidence: ['1', '2', '3']
    }
  },
  {
    name: 'gives a reset time to work',
    input: input(attempts(parser, parser, parser, parser), {
      interventions: [{ attempt: '3', action: 'reset' }]
    }),
    expected: { action: 'continue', reason: 'repeated_once', confidence: 0.5, evidence: ['4'] }
  },
  {
    name: 'escalates once a reset has not helped',
    input: input(attempts(parser, parser, parser, parser, parser), {
      interventions: [{ attempt: '3', action: 'reset' }]
    }),
    expected: {
      action: 'escalate',
      reason: 'no_gain_after_reset',
      confidence: 0.9,
      evidence: ['1', '2', '3', '4', '5']
    }
  },
  {
    name: 'changes a recorded approach before it changes the worker',
    input: input(attempts(parser, parser, parser, parser, parser), {
      approaches: named(attempts(parser, parser, parser, parser, parser)),
      interventions: [{ attempt: '3', action: 'reset' }]
    }),
    expected: {
      action: 'pivot',
      reason: 'approach_repeated',
      confidence: 0.9,
      evidence: ['1', '2', '3', '4', '5']
    }
  },
  {
    name: 'changes the worker once a new approach has not helped either',
    input: input(attempts(parser, parser, parser, parser, parser, parser, parser), {
      approaches: named(attempts(parser, parser, parser, parser, parser, parser, parser)),
      interventions: [
        { attempt: '3', action: 'reset' },
        { attempt: '5', action: 'pivot' }
      ]
    }),
    expected: {
      action: 'rotate',
      reason: 'approach_repeated',
      confidence: 0.9,
      evidence: ['1', '2', '3', '5', '6', '7']
    }
  },
  {
    name: 'goes back when the same change keeps ending worse than the best checkpoint',
    input: input(
      attempts(
        { ...worse, progress: 'gain', approach: 'cache', checkpoint: '1' },
        { ...worse, ...parser },
        { ...worse, ...parser },
        { ...worse, ...parser }
      ),
      { restorable: '1' }
    ),
    expected: {
      action: 'backtrack',
      reason: 'worse_than_checkpoint',
      confidence: 0.9,
      evidence: ['1', '2', '3', '4'],
      checkpoint: '1'
    }
  },
  {
    name: 'says nothing about an attempt nobody could measure',
    input: input(attempts(parser, parser, { progress: 'unknown', failure: null, checks: null })),
    expected: { action: 'continue', reason: 'insufficient_data', confidence: 0.3, evidence: ['3'] }
  },
  {
    name: 'ends spent work without calling it done',
    input: input(repeatedFailures, {
      allowance: { attempts: limit(3, 3), activeMs: limit(null, null), costUsd: limit(null, null) }
    }),
    expected: { action: 'terminate', reason: 'allowance_spent', confidence: 1, evidence: ['3'] }
  },
  {
    name: 'leaves acceptance to the engine when every check passes',
    input: input(attempts(parser, { ...parser, failure: null, checks: { passed: 1, total: 1 } }), {
      remaining: { passed: 1, total: 1 }
    }),
    expected: {
      action: 'continue',
      reason: 'acceptance_undecided',
      confidence: 0.5,
      evidence: ['2']
    }
  },
  {
    name: 'acts on a verified matcher signal when the attempts look different',
    input: { ...changingFailures, signals: [signal()] },
    expected: {
      action: 'reset',
      reason: 'approach_repeated',
      confidence: 0.9,
      evidence: ['1', '2', '3']
    }
  },
  {
    name: 'ignores a matcher signal below the verified bar',
    input: { ...changingFailures, signals: [signal({ count: 2 })] },
    expected: { action: 'continue', reason: 'results_changing', confidence: 0.7, evidence: ['3'] }
  },
  {
    name: 'ignores a recovered matcher signal',
    input: { ...changingFailures, signals: [signal({ status: 'recovered' })] },
    expected: { action: 'continue', reason: 'results_changing', confidence: 0.7, evidence: ['3'] }
  },
  {
    name: 'lets a gain override a matcher signal',
    input: input(attempts(parser, parser, { ...parser, progress: 'gain', failure: null }), {
      signals: [signal()]
    }),
    expected: { action: 'continue', reason: 'making_gains', confidence: 0.9, evidence: ['3'] }
  },
  {
    name: 'waits on external work however strong the matcher signal',
    input: input(repeatedFailures, {
      waiting: { on: 'ci', until: AT + 60_000 },
      signals: [signal()]
    }),
    expected: {
      action: 'wait',
      reason: 'external_wait',
      confidence: 1,
      evidence: ['3'],
      wake: { on: 'ci', at: AT + 60_000 }
    }
  },
  {
    name: 'restores the checkpoint on a verified regression signal',
    input: input(
      attempts(
        { progress: 'gain', failure: null, checks: { passed: 1, total: 1 }, checkpoint: '1' },
        { progress: 'worse', failure: FAILURE.score, approach: 'parser' },
        { progress: 'worse', failure: FAILURE.score, approach: 'parser' }
      ),
      { restorable: '1', signals: [signal({ pattern: 'regression' })] }
    ),
    expected: {
      action: 'backtrack',
      reason: 'worse_than_checkpoint',
      confidence: 0.9,
      evidence: ['1', '2', '3'],
      checkpoint: '1'
    }
  },
  {
    name: 'ignores a matcher signal from before the latest gain',
    input: input(
      attempts(
        parser,
        parser,
        { ...parser, progress: 'gain', failure: null },
        { approach: 'parser', failure: FAILURE.score }
      ),
      { signals: [signal({ attempts: ['1', '2'] })] }
    ),
    expected: { action: 'continue', reason: 'novel_work', confidence: 0.7, evidence: ['4'] }
  },
  {
    name: 'ignores a matcher signal that spans an intervention',
    input: input(attempts(parser, parser, parser, parser, parser), {
      interventions: [{ attempt: '3', action: 'reset' }],
      signals: [signal({ attempts: ['1', '2', '3', '4', '5'], count: 5 })]
    }),
    expected: {
      action: 'escalate',
      reason: 'no_gain_after_reset',
      confidence: 0.9,
      evidence: ['1', '2', '3', '4', '5']
    }
  },
  {
    name: 'counts a duplicated matcher signal once',
    input: { ...changingFailures, signals: [signal(), signal()] },
    expected: {
      action: 'reset',
      reason: 'approach_repeated',
      confidence: 0.9,
      evidence: ['1', '2', '3']
    }
  },
  {
    name: 'ignores error-less matcher evidence at low confidence',
    input: { ...changingFailures, signals: [signal({ confidence: 0.4 })] },
    expected: { action: 'continue', reason: 'results_changing', confidence: 0.7, evidence: ['3'] }
  },
  {
    name: 'ends spent work however strong the matcher signal',
    input: input(repeatedFailures, {
      signals: [signal()],
      allowance: { attempts: limit(3, 3), activeMs: limit(null, null), costUsd: limit(null, null) }
    }),
    expected: { action: 'terminate', reason: 'allowance_spent', confidence: 1, evidence: ['3'] }
  },
  {
    name: 'carries a verified signal at production length',
    input: input(repeatedFailures, {
      subject: `stage:${'a'.repeat(64)}`,
      objective: `definition:${'b'.repeat(64)}`,
      signals: [
        signal({
          subject: `stage:${'a'.repeat(64)}`,
          objective: `definition:${'b'.repeat(64)}`
        })
      ]
    }),
    expected: {
      action: 'reset',
      reason: 'approach_repeated',
      confidence: 0.9,
      evidence: ['1', '2', '3']
    }
  }
]

/** Inputs that must be refused, because they carry what a referee may not see. */
export const REFEREE_REFUSED_INPUTS = [
  { name: 'a transcript', input: { ...input(repeatedFailures), transcript: 'MARKER-TRANSCRIPT' } },
  {
    name: 'private reasoning on an attempt',
    input: input(attempts({ ...parser, reasoning: 'MARKER-REASONING' }))
  },
  {
    name: 'an evaluation-only label',
    input: input(attempts({ ...parser, label: 'MARKER-LABEL' }))
  },
  {
    name: 'text in place of a digest',
    input: input(attempts({ ...parser, failure: 'expected MARKER-ANSWER' }))
  },
  { name: 'another version', input: { ...input(repeatedFailures), version: 2 } },
  {
    name: 'a matcher signal past certainty',
    input: input(repeatedFailures, { signals: [signal({ confidence: 1.5 })] })
  },
  {
    name: 'an invented matcher pattern',
    input: input(repeatedFailures, { signals: [signal({ pattern: 'made-up' })] })
  },
  {
    name: 'a raw command as matcher evidence',
    input: input(repeatedFailures, { signals: [signal({ evidence: ['pnpm test'] })] })
  },
  {
    name: 'a matcher signal bound to another subject',
    input: input(repeatedFailures, { signals: [signal({ subject: 'example:other' })] })
  },
  {
    name: 'a matcher signal repeating one attempt',
    input: input(repeatedFailures, { signals: [signal({ attempts: ['1', '1', '1'] })] })
  },
  {
    name: 'a matcher signal repeating evidence',
    input: input(repeatedFailures, { signals: [signal({ evidence: ['e1', 'e1'] })] })
  },
  {
    name: 'a matcher signal without evidence',
    input: input(repeatedFailures, { signals: [signal({ evidence: [] })] })
  },
  {
    name: 'a matcher signal naming attempts outside the input',
    input: input(repeatedFailures, { signals: [signal({ attempts: ['8', '9'] })] })
  },
  {
    name: 'duplicate attempt ids in the input',
    input: {
      ...input(repeatedFailures),
      attempts: [repeatedFailures[0], repeatedFailures[0], repeatedFailures[2]]
    }
  }
]

const POLICY = { mode: 'act', minConfidence: 0.6, cooldown: 2 }
const HOST = {
  now: AT + 1000,
  owned: true,
  supported: ['continue', 'reset', 'wait', 'escalate'],
  holds: []
}
const stalled = input(repeatedFailures)
const advice = {
  version: 1,
  basis: { subject: 'example:work', objective: 'goal:1', attempt: '3' },
  action: 'reset',
  reason: 'approach_repeated',
  evidence: ['1', '2', '3'],
  confidence: 0.9,
  checkpoint: null,
  wake: null,
  issuedAt: AT,
  expiresAt: AT + 600_000
}
const RESET = { action: 'reset', checkpoint: null, wake: null }

function decision(name, expected, { recommendation = {}, policy = {}, host = {}, about } = {}) {
  return {
    name,
    recommendation: { ...advice, ...recommendation },
    input: about ?? stalled,
    policy: { ...POLICY, ...policy },
    host: { ...HOST, ...host },
    expected:
      typeof expected === 'string'
        ? { effective: null, veto: expected }
        : { effective: expected, veto: null }
  }
}

export const REFEREE_DECISION_FIXTURES = [
  decision('acts on advice nothing speaks against', RESET),
  decision('changes nothing by default', 'advisory_only', { policy: { mode: 'advise' } }),
  decision('drops advice that expired', 'expired_recommendation', {
    host: { now: AT + 600_000 }
  }),
  decision('drops advice about another attempt', 'stale_recommendation', {
    recommendation: { basis: { ...advice.basis, attempt: '2' } }
  }),
  decision('drops advice about an earlier objective', 'stale_recommendation', {
    recommendation: { basis: { ...advice.basis, objective: 'goal:0' } }
  }),
  decision('drops advice that cites evidence nobody has', 'evidence_unknown', {
    recommendation: { evidence: ['3', '9'] }
  }),
  decision('drops advice with anything added to it', 'malformed_recommendation', {
    recommendation: { completed: true }
  }),
  decision('drops an answer that would mean done', 'malformed_recommendation', {
    recommendation: { action: 'complete' }
  }),
  decision('acts only for the engine that owns the work', 'not_owner', { host: { owned: false } }),
  ...[
    'stop_requested',
    'user_decision',
    'protected_path',
    'required_check',
    'approval_missing',
    'hard_cap',
    'resource_unavailable',
    'decision_overtaken'
  ].map((hold) => decision(`lets ${hold} outrank advice`, hold, { host: { holds: [hold] } })),
  ...['pivot', 'rotate', 'explore', 'backtrack', 'terminate'].map((action) =>
    decision(`reports ${action} as unsupported`, 'unsupported_action', {
      recommendation: { action }
    })
  ),
  decision('keeps an experiment to continue and reset', 'not_in_experiment', {
    recommendation: { action: 'escalate' },
    policy: { mode: 'experiment' }
  }),
  decision('resets in an experiment', RESET, { policy: { mode: 'experiment' } }),
  decision('goes back only to the checkpoint that can be restored', 'checkpoint_not_restorable', {
    recommendation: { action: 'backtrack', checkpoint: '1' },
    host: { supported: ['backtrack'] }
  }),
  decision('never waits without saying for what', 'wait_without_condition', {
    recommendation: { action: 'wait' }
  }),
  decision(
    'never waits longer than an hour',
    { action: 'wait', checkpoint: null, wake: { on: 'review', at: AT + 1000 + 3_600_000 } },
    { recommendation: { action: 'wait', wake: { on: 'review', at: null } } }
  ),
  decision('ignores advice below the threshold', 'low_confidence', {
    recommendation: { confidence: 0.59 }
  }),
  decision('leaves attempts between two resets', 'cooling_down', {
    about: { ...stalled, interventions: [{ attempt: '2', action: 'reset' }] }
  }),
  decision('starts nothing new on a spent allowance', 'allowance_spent', {
    about: { ...stalled, allowance: { ...stalled.allowance, costUsd: limit(5, 5) } }
  }),
  decision('does not take unknown spend for none', 'allowance_unknown', {
    about: { ...stalled, allowance: { ...stalled.allowance, costUsd: limit(5, null) } }
  })
]

/**
 * Work to replay through an engine with its own checks and records, with nothing outside it. Each
 * attempt prints `output` and fails; `changed` says whether it left other files. Tell the engine
 * nothing about which files, so every engine holds the same evidence. `cites` counts from 0.
 */
export const REFEREE_SCENARIOS = [
  {
    name: 'repeated verified failures without a change',
    attempts: [
      { output: 'FAIL parser.test.ts: expected 2 got 3 in 120 ms', changed: true },
      { output: 'FAIL parser.test.ts: expected 2 got 3 in 98 ms', changed: false },
      { output: 'FAIL parser.test.ts: expected 2 got 3 in 131 ms', changed: false }
    ],
    expected: { action: 'reset', reason: 'approach_repeated', confidence: 0.9, cites: [0, 1, 2] }
  },
  {
    name: 'different edits that leave the same failure',
    attempts: [
      { output: 'FAIL parser.test.ts: expected 2 got 3', changed: true },
      { output: 'FAIL parser.test.ts: expected 2 got 3', changed: true },
      { output: 'FAIL parser.test.ts: expected 2 got 3', changed: true }
    ],
    expected: { action: 'reset', reason: 'approach_repeated', confidence: 0.6, cites: [0, 1, 2] }
  },
  {
    name: 'a slow rewrite that keeps moving',
    attempts: [
      { output: '4 failed: lexer, parser, printer, cli', changed: true },
      { output: '3 failed: parser, printer, cli', changed: true },
      { output: '5 failed: parser, printer, cli, types, docs', changed: true }
    ],
    expected: { action: 'continue', reason: 'results_changing', confidence: 0.7, cites: [2] }
  },
  {
    name: 'setup that has only just begun',
    attempts: [
      { output: 'Cannot find module parser', changed: true },
      { output: 'Cannot find module parser', changed: true }
    ],
    expected: { action: 'continue', reason: 'still_exploring', confidence: 0.5, cites: [0, 1] }
  }
]
