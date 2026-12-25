import { createHash } from 'node:crypto'
import { canonicalJson } from '../../../src/packages/plugin-sdk/trajectory-canonical-json.js'

/** One Git project on two hosts, another project, and a folder workspace. Every other ID repeats. */
export const TRIAL_SCOPES = [
  { project: 'project-7c1e', host: 'local' },
  { project: 'project-7c1e', host: 'ssh:build-box' },
  { project: 'project-b90d', host: 'local' },
  { project: 'folder-4d2a', host: 'local' }
]
export const TRIAL_RUNS_PER_SCOPE = 48

const FILLER_TOOLS = ['read', 'search', 'list', 'fetch']
const MODEL = { provider: 'example-provider', id: 'example-model' }
const unknown = (reason) => ({ unknown: reason })

export const TRIAL_PATTERNS = {
  exactCall: { kind: 'call', step: tool('shell', 'op-build', 'failure') },
  otherArguments: { kind: 'call', step: tool('shell', 'op-build-release', 'failure') },
  absentCall: { kind: 'call', step: tool('shell', 'op-never-planted', 'failure') },
  retriedToSuccess: {
    kind: 'retry',
    first: tool('shell', 'op-test', 'failure'),
    second: tool('shell', 'op-test', 'success')
  },
  repeatedCall: { kind: 'loop', step: tool('shell', null, null), atLeast: 3 },
  failedLintAfterEdit: {
    kind: 'sequence',
    first: { type: 'edit' },
    second: { type: 'check', name: 'lint', outcome: 'failed' },
    gap: 'next'
  },
  recoveredDeploy: {
    kind: 'sequence',
    first: tool('deploy', null, 'failure'),
    second: tool('deploy', null, 'success'),
    gap: 'later',
    sameOperation: true
  },
  forks: { kind: 'linked', parent: { run: 'run-3', attempt: 'attempt-1' } }
}

function tool(name, operation, outcome) {
  return { type: 'tool', name, ...(operation && { operation }), ...(outcome && { outcome }) }
}

function randomFrom(seed) {
  let state = seed >>> 0
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
  return { below: (limit) => Math.floor(next() * limit), chance: (odds) => next() < odds }
}

/** Writes one run the way its host would, and notes which records each motif planted. */
function createRunRecorder({ scope, run, random, plant }) {
  const deliveries = []
  let attempt = 'attempt-1'
  let epoch = `epoch-${run}-1`
  let sequence = 0
  let clock = 0
  let events = 0
  let calls = 0
  let request = null

  function emit(type, span, fields, { lost = false, recovery, id, revision = 1, parentSpan } = {}) {
    sequence += 1
    clock += 1
    events += id ? 0 : 1
    const event = {
      version: 1,
      id: id ?? `${run}-event-${events}`,
      revision,
      source: { id: 'journal', epoch, sequence },
      observedAt: new Date(Date.UTC(2026, 11, 1) + clock * 250).toISOString(),
      scope: {
        ...scope,
        objectiveRevision: '1',
        session: `session-${run}`,
        run,
        attempt,
        branch: 'main',
        turn: 'turn-1'
      },
      actor: { kind: 'agent', id: 'main' },
      span,
      parentSpan: parentSpan === undefined ? request : parentSpan,
      provenance: { producer: 'trial-generator', producerVersion: '1', basis: 'observed' },
      snapshot: null,
      coverage: { status: 'complete', missing: [] },
      type,
      ...fields,
      ...(recovery && { recovery: { version: 1, ...recovery } })
    }
    if (!lost) {
      deliveries.push(event)
    }
    return event
  }

  const nextCall = () => `call-${(calls += 1)}`
  const start = (name, operation, { call = nextCall(), retryOf = null, ...options } = {}) => {
    emit(
      'tool',
      call,
      { phase: 'started', call, name, retryOf },
      {
        ...options,
        recovery: { operation }
      }
    )
    return { call, name, operation }
  }
  const end = ({ call, name, operation }, outcome, options) =>
    emit(
      'tool',
      call,
      { phase: 'ended', call, name, outcome, durationMs: 40 },
      {
        ...options,
        recovery: { operation, ...options?.recovery }
      }
    )
  const uniqueOperation = () =>
    `fp-${createHash('sha256')
      .update(JSON.stringify([scope, run, calls, events]))
      .digest('hex')
      .slice(0, 20)}`

  return {
    deliveries,
    random,
    emit,
    start,
    end,
    uniqueOperation,
    call(name, operation, outcome, options = {}) {
      const started = start(name, operation, options)
      end(started, outcome)
      return started.call
    },
    edit: () =>
      emit('edit', `edit-${events}`, {
        file: `file-${random.below(40)}`,
        change: 'modified',
        addedLines: random.below(30),
        removedLines: random.below(10)
      }),
    check: (check, status) => emit('check', `check-${events}`, { check, status, evidence: [] }),
    /** One streamed model request: three revisions of one event, the last now and then early. */
    request({ lost = false } = {}) {
      const inference = `request-${events}`
      request = inference
      const usage = (revision, output, id) =>
        emit(
          'usage',
          inference,
          {
            inference,
            model: MODEL,
            retryOf: null,
            charge: 'new',
            tokens: {
              input: 900,
              output,
              cacheRead: 600,
              cacheWrite: 0,
              reasoning: unknown('not_reported')
            },
            cost: { currency: 'USD', micros: String(output * 15), quality: 'estimated' }
          },
          { parentSpan: null, revision, id, lost }
        )
      const { id } = usage(1, 20)
      usage(2, 80, id)
      usage(3, 140, id)
    },
    launch(origin) {
      emit(
        'launch',
        `launch-${attempt}`,
        { agent: 'example-agent', model: MODEL, origin },
        {
          parentSpan: null
        }
      )
    },
    settle: (outcome) =>
      emit(
        'settlement',
        `settled-${attempt}`,
        { target: 'attempt', outcome },
        { parentSpan: null }
      ),
    startAttempt(name) {
      attempt = name
      request = null
    },
    startEpoch() {
      epoch = `epoch-${run}-2`
      sequence = 0
    },
    plant: (pattern, nodes) => plant(pattern, { run, attempt, nodes }),
    /** A lost delivery still takes its sequence, so the hole is visible. */
    loseOne: () => emit('intervention', `steer-${events}`, { action: 'steer' }, { lost: true })
  }
}

const node = (call) => `tool:${call}`
const checkNode = ({ id }) => `check:${id}`

/** Each motif is a match or a near-match of one pattern. Scopes hold them at different runs. */
const MOTIFS = [
  function exactCall(run) {
    run.plant('exactCall', [node(run.call('shell', 'op-build', 'failure'))])
  },
  function sameToolOtherArguments(run) {
    run.plant('otherArguments', [node(run.call('shell', 'op-build-release', 'failure'))])
    run.call('shell', 'op-build', 'success')
    run.call('terminal', 'op-build', 'failure')
  },
  function exactCallWithoutItsEnding(run) {
    run.end(run.start('shell', 'op-build'), 'failure', { lost: true })
    run.call('shell', 'op-build', unknown('not_reported'))
  },
  function retriedToSuccess(run) {
    const first = run.call('shell', 'op-test', 'failure')
    const second = run.call('shell', 'op-test', 'success', { retryOf: first })
    run.plant('retriedToSuccess', [node(first), node(second)])
  },
  function retriedWithOtherArguments(run) {
    const first = run.call('shell', 'op-test', 'failure')
    run.call('shell', 'op-test-one-file', 'success', { retryOf: first })
    run.call('shell', 'op-test', 'success')
  },
  function repeatedCall(run) {
    const calls = [1, 2, 3].map(() => node(run.call('shell', 'op-loop', 'failure')))
    run.plant('repeatedCall', calls.sort())
  },
  function repeatedToolOtherArguments(run) {
    for (const operation of ['op-loop', 'op-loop', 'op-loop-verbose', 'op-loop-quiet']) {
      run.call('shell', operation, 'failure')
    }
    const replayed = run.start('shell', 'op-loop-verbose')
    const original = run.end(replayed, 'failure')
    run.emit(
      'tool',
      'call-replayed',
      { phase: 'ended', call: 'call-replayed', name: 'shell', outcome: 'failure', durationMs: 0 },
      { recovery: { operation: 'op-loop-verbose', replay: { of: original.id } } }
    )
  },
  function failedLintAfterEdit(run) {
    const edit = run.edit()
    run.plant('failedLintAfterEdit', [`edit:${edit.id}`, checkNode(run.check('lint', 'failed'))])
  },
  function failedLintAfterSomethingElse(run) {
    run.edit()
    run.call('shell', run.uniqueOperation(), 'success')
    run.check('lint', 'failed')
    run.edit()
    run.check('lint', 'passed')
  },
  function failedLintAfterLostDelivery(run) {
    run.edit()
    run.loseOne()
    run.check('lint', 'failed')
  },
  function recoveredDeploy(run) {
    const first = run.call('deploy', 'op-deploy-a', 'failure')
    run.call('shell', run.uniqueOperation(), 'success')
    const second = run.call('deploy', 'op-deploy-a', 'success')
    run.plant('recoveredDeploy', [node(first), node(second)])
  },
  function concurrentDeploys(run) {
    const first = run.start('deploy', 'op-deploy-a')
    const second = run.start('deploy', 'op-deploy-a')
    run.end(first, 'failure')
    run.end(second, 'success')
    run.call('deploy', 'op-deploy-b', 'success')
  },
  function deployAcrossRestart(run) {
    run.call('deploy', 'op-deploy-a', 'failure')
    run.startEpoch()
    run.call('deploy', 'op-deploy-a', 'success')
  },
  function conflictingEndings(run) {
    const call = run.start('shell', 'op-build')
    run.end(call, 'failure')
    run.end(call, 'success')
  }
]

function writeFiller(run) {
  run.request({ lost: run.random.chance(0.05) })
  const batch = Array.from({ length: 1 + run.random.below(4) }, () =>
    run.start(FILLER_TOOLS[run.random.below(FILLER_TOOLS.length)], run.uniqueOperation())
  )
  while (batch.length > 0) {
    const [call] = batch.splice(run.random.below(batch.length), 1)
    run.end(call, run.random.chance(0.1) ? 'failure' : 'success', {
      lost: run.random.chance(0.03)
    })
  }
  if (run.random.chance(0.3)) {
    run.edit()
    run.check('types', 'passed')
  }
}

function writeRun({ scope, scopeIndex, index, plant }) {
  const run = createRunRecorder({
    scope,
    run: `run-${index}`,
    random: randomFrom(1000 * scopeIndex + index),
    plant
  })
  run.launch({ kind: 'new' })
  const motif = MOTIFS[(index + scopeIndex * 5) % MOTIFS.length]
  for (let turn = 0; turn < 8; turn += 1) {
    writeFiller(run)
    if (turn === 4) {
      motif(run)
    }
  }
  run.settle('success')
  const parent = { host: scope.host, session: `session-run-${index}`, run: `run-${index}` }
  if (index % 4 === scopeIndex) {
    run.startAttempt('attempt-2')
    run.launch({
      kind: 'fork',
      parent: { ...parent, attempt: 'attempt-1' },
      at: unknown('not_reported')
    })
    if (index === 3) {
      run.plant('forks', [])
    }
    // Counts towards no loop: the other calls of this operation belong to the first attempt.
    run.call('shell', 'op-loop', 'failure')
    writeFiller(run)
  }
  return run.deliveries
}

/** Wire trouble a real peer causes. Each value is still something `accept` must answer. */
function disturb(deliveries, random) {
  const sent = []
  for (const event of deliveries) {
    sent.push(event)
    if (random.chance(0.04)) {
      sent.push({ ...event, observedAt: unknown('redelivered') })
    }
    if (event.type === 'usage' && event.revision === 3 && random.chance(0.2)) {
      sent.push({ ...event, revision: 1, tokens: { ...event.tokens, output: 20 } })
    }
    if (event.type === 'edit' && random.chance(0.05)) {
      sent.push({ ...event, change: 'deleted' })
    }
    if (random.chance(0.004)) {
      sent.push({ ...event, id: `${event.id}-later`, version: 2, type: 'later' })
    }
    if (random.chance(0.004)) {
      sent.push({ ...event, id: `${event.id}-extra`, prompt: 'not part of the contract' })
    }
  }
  for (let index = 0; index + 3 < sent.length; index += 4) {
    if (random.chance(0.2)) {
      ;[sent[index], sent[index + 2]] = [sent[index + 2], sent[index]]
    }
  }
  return sent
}

/** The same bytes for the same arguments, on every machine. */
export function createTrialCorpus({ runsPerScope = TRIAL_RUNS_PER_SCOPE } = {}) {
  const deliveries = []
  const planted = []
  for (let index = 0; index < runsPerScope; index += 1) {
    TRIAL_SCOPES.forEach((scope, scopeIndex) => {
      const plant = (pattern, record) => planted.push({ scope: scopeIndex, pattern, ...record })
      deliveries.push(
        ...disturb(
          writeRun({ scope, scopeIndex, index, plant }),
          randomFrom(9000 + 1000 * scopeIndex + index)
        )
      )
    })
  }
  return { deliveries, planted }
}

export const digestOf = (value) => createHash('sha256').update(canonicalJson(value)).digest('hex')
