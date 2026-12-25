const sha = (character) => character.repeat(64)
const unknown = (reason) => ({ unknown: reason })
const at = (second) => `2026-12-24T10:00:${String(second).padStart(2, '0')}.000Z`

const scope = {
  project: 'project-7f3a',
  host: 'ssh:build-box',
  objectiveRevision: '3',
  session: 'session-1',
  run: 'run-1',
  attempt: 'attempt-1',
  branch: 'main',
  turn: 'turn-1'
}
const model = { provider: 'anthropic', id: 'claude-opus-5-6' }
const attemptReference = {
  host: scope.host,
  session: scope.session,
  run: scope.run,
  attempt: scope.attempt
}

function event(id, sequence, type, span, fields, { scope: scoped = {}, ...envelope } = {}) {
  return {
    version: 1,
    id,
    revision: 1,
    source: { id: 'agent-journal', epoch: 'epoch-1', sequence },
    observedAt: at(sequence),
    scope: { ...scope, ...scoped },
    actor: { kind: 'agent', id: 'main' },
    span,
    parentSpan: 'request-1',
    provenance: { producer: 'example-agent', producerVersion: '1.4.0', basis: 'observed' },
    snapshot: null,
    coverage: { status: 'complete', missing: [] },
    type,
    ...fields,
    ...envelope
  }
}

const launch = (id, sequence, origin, envelope) =>
  event(
    id,
    sequence,
    'launch',
    `launch-${id}`,
    { agent: 'example-agent', model, origin },
    { parentSpan: null, ...envelope }
  )

const usage = (id, sequence, inference, output, envelope, fields) =>
  event(
    id,
    sequence,
    'usage',
    inference,
    {
      inference,
      model,
      retryOf: null,
      charge: 'new',
      tokens: {
        input: 1200,
        output,
        cacheRead: 1000,
        cacheWrite: 0,
        reasoning: unknown('not_reported')
      },
      cost: { currency: 'USD', micros: '4200', quality: 'estimated' },
      ...fields
    },
    { parentSpan: null, ...envelope }
  )

const started = (id, sequence, call, name, envelope) =>
  event(id, sequence, 'tool', call, { phase: 'started', call, name, retryOf: null }, envelope)

const ended = (id, sequence, call, name, outcome, envelope) =>
  event(
    id,
    sequence,
    'tool',
    call,
    { phase: 'ended', call, name, outcome, durationMs: 120 },
    envelope
  )

const settled = (id, sequence, target, outcome, envelope) =>
  event(
    id,
    sequence,
    'settlement',
    `settled-${id}`,
    { target, outcome },
    { parentSpan: null, ...envelope }
  )

const deliveredAgain = (value, sequence) => ({
  ...value,
  source: { ...value.source, sequence },
  observedAt: at(sequence)
})

function node(id, fields) {
  return {
    id,
    type: id.split(':')[0],
    parent: null,
    retryOf: null,
    outcome: null,
    charge: null,
    signals: [],
    events: [],
    replays: [],
    ...fields
  }
}

const toolNode = (call, outcome, events, fields) =>
  node(`tool:${call}`, { parent: 'usage:request-1', outcome, events, ...fields })

function attempt(nodes, fields) {
  return {
    project: scope.project,
    host: scope.host,
    run: scope.run,
    attempt: scope.attempt,
    sessions: ['session-1'],
    origin: { kind: 'new' },
    outcome: unknown('missing_settlement'),
    nodes,
    gaps: [],
    ...fields
  }
}

const open = { reason: 'missing_settlement', node: null }

const grepEnd = ended('grep-end', 7, 'grep', 'Grep', 'success')
const parallel = {
  name: 'parallel tools ending in reverse order with a replayed close',
  deliveries: [
    launch('launch', 1, { kind: 'new' }),
    usage('usage', 2, 'request-1', 10),
    started('read-start', 3, 'read', 'Read'),
    started('grep-start', 4, 'grep', 'Grep'),
    { ...usage('usage', 5, 'request-1', 60), revision: 2 },
    { ...usage('usage', 6, 'request-1', 90), revision: 3 },
    grepEnd,
    ended('read-end', 8, 'read', 'Read', 'failure'),
    deliveredAgain(grepEnd, 9),
    settled('turn-settled', 10, 'turn', 'success'),
    settled('attempt-settled', 11, 'attempt', 'success')
  ],
  receipts: [
    'accepted',
    'accepted',
    'accepted',
    'accepted',
    'revised',
    'revised',
    'accepted',
    'accepted',
    'duplicate',
    'accepted',
    'accepted'
  ],
  graph: {
    attempts: [
      attempt(
        [
          node('launch:launch', { events: ['launch'] }),
          node('settlement:attempt', { outcome: 'success', events: ['attempt-settled'] }),
          node('settlement:turn:turn-1', { outcome: 'success', events: ['turn-settled'] }),
          toolNode('grep', 'success', ['grep-end', 'grep-start']),
          toolNode('read', 'failure', ['read-end', 'read-start']),
          node('usage:request-1', { charge: 'new', events: ['usage'] })
        ],
        { outcome: 'success' }
      )
    ],
    operations: []
  }
}

const resumedSource = (sequence) => ({ id: 'agent-journal', epoch: 'epoch-2', sequence })
const resumed = (sequence, turn = 'turn-1') => ({
  source: resumedSource(sequence),
  scope: { session: 'session-2', turn }
})
const resumedClose = ended('read-end-again', 21, 'read', 'Read', 'success', resumed(2))
const resume = {
  name: 'resumed session with a close repeated under another ID and a missing close',
  deliveries: [
    launch('launch', 1, { kind: 'new' }),
    usage('usage', 2, 'request-1', 90),
    started('read-start', 3, 'read', 'Read'),
    started('shell-start', 4, 'shell', 'Bash'),
    ended('read-end', 5, 'read', 'Read', 'success'),
    launch('resume', 20, { kind: 'resume' }, resumed(1)),
    resumedClose,
    deliveredAgain(resumedClose, 3),
    usage('usage-2', 23, 'request-2', 30, resumed(4, 'turn-2')),
    started('edit-start', 24, 'edit', 'Edit', { ...resumed(5, 'turn-2'), parentSpan: 'request-2' }),
    ended('edit-end', 25, 'edit', 'Edit', 'success', {
      ...resumed(6, 'turn-2'),
      parentSpan: 'request-2'
    })
  ],
  receipts: [
    'accepted',
    'accepted',
    'accepted',
    'accepted',
    'accepted',
    'accepted',
    'accepted',
    'duplicate',
    'accepted',
    'accepted',
    'accepted'
  ],
  graph: {
    attempts: [
      attempt(
        [
          node('launch:launch', { events: ['launch'] }),
          node('launch:resume', { events: ['resume'] }),
          toolNode('edit', 'success', ['edit-end', 'edit-start'], { parent: 'usage:request-2' }),
          toolNode('read', 'success', ['read-end', 'read-end-again', 'read-start']),
          toolNode('shell', unknown('missing_close'), ['shell-start']),
          node('usage:request-1', { charge: 'new', events: ['usage'] }),
          node('usage:request-2', { charge: 'new', events: ['usage-2'] })
        ],
        {
          sessions: ['session-1', 'session-2'],
          gaps: [open, { reason: 'missing_close', node: 'tool:shell' }]
        }
      )
    ],
    operations: []
  }
}

const forkedScope = { session: 'session-3', attempt: 'attempt-2', branch: 'branch-2' }
const forkOrigin = { kind: 'fork', parent: attemptReference, at: 'read-end' }
const fork = {
  name: 'fork that reuses a call ID in its own attempt',
  deliveries: [
    launch('launch', 1, { kind: 'new' }),
    usage('usage', 2, 'request-1', 90),
    started('read-start', 3, 'read', 'Read'),
    ended('read-end', 4, 'read', 'Read', 'success'),
    launch('fork', 5, forkOrigin, { scope: forkedScope }),
    usage('fork-usage', 6, 'request-1', 20, { scope: forkedScope }),
    started('fork-read-start', 7, 'read', 'Read', { scope: forkedScope }),
    ended('fork-read-end', 8, 'read', 'Read', 'failure', { scope: forkedScope })
  ],
  receipts: Array.from({ length: 8 }, () => 'accepted'),
  graph: {
    attempts: [
      attempt(
        [
          node('launch:launch', { events: ['launch'] }),
          toolNode('read', 'success', ['read-end', 'read-start']),
          node('usage:request-1', { charge: 'new', events: ['usage'] })
        ],
        { gaps: [open] }
      ),
      attempt(
        [
          node('launch:fork', { events: ['fork'] }),
          toolNode('read', 'failure', ['fork-read-end', 'fork-read-start']),
          node('usage:request-1', { charge: 'new', events: ['fork-usage'] })
        ],
        { attempt: 'attempt-2', sessions: ['session-3'], origin: forkOrigin, gaps: [open] }
      )
    ],
    operations: []
  }
}

const childAttempt = {
  host: scope.host,
  session: 'session-4',
  run: 'run-1',
  attempt: 'child-1'
}
const inChild = { actor: { kind: 'subagent', id: 'reviewer' }, parentSpan: 'child' }
const work = {
  name: 'partial trace of child work, an edit, a check, a compaction and an intervention',
  deliveries: [
    event(
      'child-start',
      1,
      'child',
      'child',
      { phase: 'started', child: childAttempt },
      { parentSpan: 'lost-request' }
    ),
    started('child-read-start', 2, 'child-read', 'Read', inChild),
    ended('child-read-end', 3, 'child-read', 'Read', 'timeout', inChild),
    event(
      'child-end',
      4,
      'child',
      'child',
      { phase: 'ended', child: childAttempt, outcome: 'success' },
      { parentSpan: unknown('not_reported') }
    ),
    event(
      'edited',
      5,
      'edit',
      'edited',
      {
        file: 'file-91c2',
        change: 'modified',
        addedLines: 4,
        removedLines: unknown('not_reported')
      },
      { parentSpan: null, snapshot: { id: 'snapshot-2', digest: sha('a') } }
    ),
    event(
      'checked',
      6,
      'check',
      'checked',
      {
        check: 'verify:tests-pass',
        status: 'unavailable',
        evidence: [{ id: 'gate-output-1', digest: null }]
      },
      {
        parentSpan: null,
        snapshot: unknown('peer_unsupported'),
        coverage: { status: 'partial', missing: ['duration_not_reported'] }
      }
    ),
    event(
      'compacted',
      7,
      'compaction',
      'compacted',
      {
        trigger: 'automatic',
        tokensBefore: 180_000,
        tokensAfter: unknown('not_reported'),
        outcome: 'success'
      },
      { parentSpan: null }
    ),
    event(
      'steered',
      8,
      'intervention',
      'steered',
      { action: 'steer' },
      { parentSpan: null, actor: { kind: 'user', id: null } }
    ),
    settled('settled', 9, 'turn', unknown('exit_not_observed'), {
      provenance: { producer: 'example-agent', producerVersion: '1.4.0', basis: 'inferred' }
    })
  ],
  receipts: Array.from({ length: 9 }, () => 'accepted'),
  graph: {
    attempts: [
      attempt(
        [
          node('check:checked', { events: ['checked'] }),
          node('child:child', {
            parent: unknown('missing_parent'),
            outcome: 'success',
            events: ['child-end', 'child-start']
          }),
          node('compaction:compacted', { outcome: 'success', events: ['compacted'] }),
          node('edit:edited', { events: ['edited'] }),
          node('intervention:steered', { events: ['steered'] }),
          node('settlement:turn:turn-1', {
            outcome: unknown('exit_not_observed'),
            events: ['settled']
          }),
          toolNode('child-read', 'timeout', ['child-read-end', 'child-read-start'], {
            parent: 'child:child'
          })
        ],
        {
          origin: unknown('missing_launch'),
          gaps: [
            { reason: 'missing_launch', node: null },
            open,
            { reason: 'partial_coverage', node: 'check:checked' },
            { reason: 'missing_parent', node: 'child:child' },
            { reason: 'exit_not_observed', node: 'settlement:turn:turn-1' }
          ]
        }
      )
    ],
    operations: []
  }
}

const recovery = (fields) => ({ recovery: { version: 1, ...fields } })
const owner = (generation) => ({ task: 'deploy', holder: 'worker-1', generation })
const task = (id, sequence, phase, fields) =>
  event(
    id,
    sequence,
    'task',
    'deploy-task',
    { phase, task: 'deploy' },
    { parentSpan: null, ...recovery({ operation: 'op-deploy', ...fields }) }
  )
const wake = { signal: { id: 'signal-1', kind: 'timer' }, owner: owner(2) }
const recovered = {
  name: 'parked task with a duplicate wake, a late receipt and a replayed prior result',
  deliveries: [
    launch('launch', 1, { kind: 'new' }),
    usage('usage', 2, 'request-1', 90),
    started('deploy-start', 3, 'deploy', 'Deploy', recovery({ operation: 'op-deploy' })),
    task('parked', 4, 'parked', {
      owner: owner(1),
      checkpoint: { id: 'checkpoint-1', digest: sha('b') }
    }),
    ended('deploy-cut-off', 5, 'deploy', 'Deploy', 'interruption', {
      ...recovery({
        operation: 'op-deploy',
        interruption: { cause: 'host_restart', effect: unknown('receipt_pending') }
      })
    }),
    task('wake', 6, 'woken', wake),
    task('wake-again', 7, 'woken', wake),
    ended('deploy-receipt', 8, 'deploy', 'Deploy', 'success', {
      ...recovery({
        operation: 'op-deploy',
        reconciliation: {
          supersedes: ['deploy-cut-off'],
          receipt: { id: 'receipt-1', digest: sha('c') }
        }
      })
    }),
    ended('deploy-replayed', 9, 'deploy', 'Deploy', 'success', {
      parentSpan: 'deploy-task',
      ...recovery({ operation: 'op-deploy', replay: { of: 'deploy-receipt' } })
    }),
    usage(
      'usage-replayed',
      10,
      'request-1',
      90,
      recovery({ checkpoint: { id: 'checkpoint-1', digest: null }, replay: { of: 'usage' } }),
      { charge: 'replayed' }
    ),
    usage('usage-2', 11, 'request-2', 15)
  ],
  receipts: Array.from({ length: 11 }, () => 'accepted'),
  graph: {
    attempts: [
      attempt(
        [
          node('launch:launch', { events: ['launch'] }),
          node('task:deploy', { signals: ['signal-1'], events: ['parked', 'wake', 'wake-again'] }),
          toolNode('deploy', 'success', ['deploy-cut-off', 'deploy-receipt', 'deploy-start'], {
            replays: ['deploy-replayed']
          }),
          node('usage:request-1', {
            charge: 'new',
            events: ['usage'],
            replays: ['usage-replayed']
          }),
          node('usage:request-2', { charge: 'new', events: ['usage-2'] })
        ],
        { gaps: [open] }
      )
    ],
    operations: [
      {
        project: scope.project,
        host: scope.host,
        operation: 'op-deploy',
        executions: [{ run: 'run-1', attempt: 'attempt-1', node: 'tool:deploy' }],
        replays: ['deploy-replayed']
      }
    ]
  }
}

const conversation = 'conversation-1'
const requestContext = (segments, request) => ({
  context: {
    version: 1,
    request: {
      segments: [
        { part: 'tools', fingerprint: 'tools-1', loose: 'tool-set-1', characters: 9200 },
        ...segments
      ],
      evicted: [],
      ...request
    }
  }
})

const measured = {
  name: 'requests that say what stood in their context',
  deliveries: [
    launch('launch', 1, { kind: 'new' }),
    usage(
      'usage',
      2,
      'request-1',
      90,
      requestContext(
        [
          { part: 'system', fingerprint: 'system-1', loose: 'system-undated', characters: 4100 },
          { part: 'conversation', fingerprint: conversation, characters: 60 }
        ],
        { messages: 1, shared: unknown('first_request') }
      )
    ),
    started('read', 3, 'read', 'Read'),
    ended('read-end', 4, 'read', 'Read', 'success', {
      context: {
        version: 1,
        result: {
          kind: 'read',
          output: 'output-1',
          source: 'app-lines',
          revision: 'app-content-1',
          characters: 6000
        }
      }
    }),
    usage(
      'usage-2',
      5,
      'request-2',
      15,
      requestContext(
        [
          { part: 'system', fingerprint: 'system-2', loose: 'system-undated', characters: 4100 },
          { part: 'conversation', fingerprint: 'conversation-2', characters: 6200 }
        ],
        {
          messages: 3,
          shared: { with: conversation, messages: 1, characters: 60 },
          evicted: ['output-1']
        }
      )
    )
  ],
  receipts: Array.from({ length: 5 }, () => 'accepted'),
  graph: {
    attempts: [
      attempt(
        [
          node('launch:launch', { events: ['launch'] }),
          toolNode('read', 'success', ['read', 'read-end']),
          node('usage:request-1', { charge: 'new', events: ['usage'] }),
          node('usage:request-2', { charge: 'new', events: ['usage-2'] })
        ],
        { gaps: [open] }
      )
    ],
    operations: []
  }
}

/** Data only, so every adapter runs the same cases. One uses recovery fields, and the last one
 *  context fields. */
export const TRAJECTORY_SCENARIOS = [parallel, resume, fork, work, recovered, measured]

const readable = grepEnd
const readCase = (name, status, reason, value) => ({ name, value, status, reason })
const malformed = (name, value) => readCase(name, 'rejected', 'malformed_event', value)

export const TRAJECTORY_READ_CASES = [
  readCase('newer event version', 'skipped', 'unsupported_version', {
    ...readable,
    version: 2,
    type: 'tool-stream',
    detail: { anything: true }
  }),
  readCase('newer event version without a readable position', 'skipped', 'unsupported_version', {
    version: 2,
    id: 'later'
  }),
  readCase('newer recovery version', 'read', null, {
    ...readable,
    recovery: { version: 2, lease: { anything: true } }
  }),
  readCase('newer context version', 'read', null, {
    ...readable,
    context: { version: 2, prompt: { anything: true } }
  }),
  malformed('text beside a context fingerprint', {
    ...measured.deliveries[1],
    ...requestContext(
      [{ part: 'system', fingerprint: 'system-1', characters: 9, text: 'You are' }],
      {
        messages: 0,
        shared: unknown('first_request')
      }
    )
  }),
  malformed('request context on a tool call', {
    ...readable,
    context: measured.deliveries[1].context
  }),
  malformed('read content on a call that has not ended', {
    ...measured.deliveries[2],
    context: measured.deliveries[3].context
  }),
  malformed('nothing', null),
  malformed('event type of another version', { ...readable, type: 'tool-stream' }),
  malformed('tool output beside the event', { ...readable, output: 'FAIL src/app.test.ts' }),
  malformed('command as a tool name', { ...readable, name: 'curl -H token' }),
  malformed('path as a file fingerprint', {
    ...work.deliveries[4],
    file: '/Users/example/project/app.ts'
  }),
  malformed('text inside an observation time', {
    ...readable,
    observedAt: '2026-12-24 (a private note)'
  }),
  malformed('outcome that is not text', { ...readable, outcome: { toString: 1 } }),
  malformed('missing token count', {
    ...parallel.deliveries[1],
    tokens: { input: 1200, output: 10, cacheRead: 1000, cacheWrite: 0 }
  }),
  malformed('inferred success', {
    ...readable,
    provenance: { ...readable.provenance, basis: 'inferred' }
  }),
  malformed('inferred passing check', {
    ...work.deliveries[5],
    status: 'passed',
    provenance: { ...readable.provenance, basis: 'inferred' }
  }),
  malformed('inferred effect of an interrupted call', {
    ...recovered.deliveries[4],
    outcome: unknown('exit_not_observed'),
    provenance: { ...readable.provenance, basis: 'inferred' },
    ...recovery({ interruption: { cause: 'host_restart', effect: 'applied' } })
  }),
  malformed('replayed response charged as new', {
    ...parallel.deliveries[1],
    ...recovery({ replay: { of: 'usage' } })
  }),
  malformed('reset that keeps its attempt', {
    ...parallel.deliveries[0],
    origin: { kind: 'reset', parent: attemptReference, at: 'read-end' }
  }),
  malformed('event that is its own parent', { ...readable, parentSpan: readable.span })
]
