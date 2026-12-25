import type { RecoveryState } from '@quirky/plugin-sdk/recovery-state'
import { afterEach, describe, expect, it } from 'vitest'
import { BackgroundTickClock } from '../../plugins/pipelines/src/engine/background-tick-clock'
import { describeRunRecovery } from '../../plugins/pipelines/src/engine/run-recovery-state'
import { recoverRun } from '../../plugins/pipelines/src/engine/run-recovery-actions'
import {
  readStageWaitStatus,
  type StageWait
} from '../../plugins/pipelines/src/engine/stage-wait-status'
import {
  oneOffLaunchState,
  STOPPED_UNCONFIRMED
} from '../../plugins/pipelines/src/one-off/one-off-launch-state'
import { syncScopeEvents } from '../../plugins/pipelines/src/worker-scope-events'
import {
  closeOneOffPipelineRuns,
  OneOffPipelineRun,
  projectKey,
  shellGate
} from './helpers/one-off-pipeline-run'

const SECRET = 'marker-8842'
const approval = { kind: 'approval' } as const
const NEXT_TICK = '2023-11-14T22:14:20.000Z'

afterEach(closeOneOffPipelineRuns)

async function recoveryOf(
  f: OneOffPipelineRun,
  clock = new BackgroundTickClock(0),
  caller: 'desktop' | 'tool' = 'desktop'
): Promise<RecoveryState> {
  return describeRunRecovery(f.runs, f.run, {
    caller,
    wait: await readStageWaitStatus(f.scope, f.run),
    clock,
    nowMs: f.nowMs
  })
}

function available(recovery: RecoveryState): string[] {
  return (recovery.items[0]?.actions ?? []).flatMap((entry) =>
    entry.available ? [entry.action] : []
  )
}

/** Quirky asks for the agent and never hears back. */
async function lostStart(stage: Parameters<OneOffPipelineRun['start']>[0] = {}) {
  const f = new OneOffPipelineRun()
  f.workstreams.faults.failNextStartWorkerWithTimeout = true
  await f.start({ prompt: `Fix ${SECRET}.`, ...stage }, `Goal ${SECRET}`)
  return f
}

async function askedOwner() {
  const f = new OneOffPipelineRun()
  await f.start({ gate: approval })
  await f.handOver(0, `Made ${SECRET}`)
  return f
}

async function askedAboutPlan() {
  const f = new OneOffPipelineRun()
  await f.start({ gate: approval }, undefined, [
    { id: 'plan', name: 'Plan', prompt: 'Plan it.', gate: approval }
  ])
  await f.engine.advanceStage(projectKey, { runId: f.runId, stageId: 'plan' })
  return f
}

it('says nothing is waiting while the confirmed agent works', async () => {
  const f = new OneOffPipelineRun()
  await f.start({})
  const recovery = await recoveryOf(f)

  expect(recovery).toMatchObject({
    items: [],
    omitted: 0,
    conversation: { state: 'bound', sessionId: f.stage.sessions[0]?.sessionId },
    fileRecovery: { state: 'not-recorded', commits: [] },
    requiredChildren: { state: 'not-tracked' },
    counters: {
      blockedSince: { state: 'counted', value: null },
      orphanedChildren: { state: 'not-tracked' },
      unknownEffects: { state: 'counted', value: 0 },
      duplicateSignals: { state: 'counted', value: 0 }
    }
  })
})

it('keeps a lost launch uncertain until the same launch is answered', async () => {
  const f = await lostStart()
  const clock = new BackgroundTickClock(0)
  clock.noteTick(f.nowMs)
  const recovery = await recoveryOf(f, clock)

  expect(recovery).toMatchObject({
    conversation: { state: 'unconfirmed', sessionId: null },
    counters: { unknownEffects: { state: 'counted', value: 1 } },
    items: [
      {
        cause: 'launch_unconfirmed',
        uncertainty: 'outcome-unknown',
        nextWake: { kind: 'scheduled', at: NEXT_TICK },
        evidence: [{ kind: 'launch-receipt', id: f.starts[0]?.operationId, state: 'available' }]
      }
    ]
  })
  expect(available(recovery)).toEqual(['inspect', 'reconcile', 'cancel'])

  await f.tick()
  expect((await recoveryOf(f)).items).toEqual([])
})

it.each([
  ['a plain stage', {}],
  ['a stage with a handoff', { handoff: { policy: 'clean' } }]
] as const)('keeps saying an agent of %s may be at work after a stop', async (_name, stage) => {
  const f = await lostStart(stage)
  await f.engine.stopRun(projectKey, f.runId)
  expect(oneOffLaunchState(f.runs, f.run)).toEqual({
    state: 'saved',
    reason: STOPPED_UNCONFIRMED
  })

  expect(await recoveryOf(f)).toMatchObject({
    status: 'stopped',
    items: [],
    conversation: { state: 'unconfirmed', sessionId: null },
    counters: { unknownEffects: { state: 'counted', value: 1 } }
  })
})

it('explains a stage held by an earlier start nobody heard of, and asks for that same start', async () => {
  const f = new OneOffPipelineRun()
  const { startWorker } = f.scope
  f.scope.startWorker = async (project, request) => {
    await startWorker(project, request)
    throw new Error('outcome unknown')
  }
  await f.start({}, undefined, [
    {
      id: 'plan',
      name: 'Plan',
      gate: { kind: 'reviewer' },
      rounds: {
        mode: 'check-then-fix',
        max: 1,
        check: { prompt: 'Review it.', handoff: { policy: 'clean' } },
        fix: {}
      }
    }
  ])
  await f.reject(null, 'Not good enough.')
  await f.answer('accept')
  expect(f.run.currentStageId).toBe('build')

  const held = await recoveryOf(f)
  expect(held).toMatchObject({
    conversation: { state: 'unconfirmed', sessionId: null },
    items: [
      {
        cause: 'earlier_launch_unconfirmed',
        subject: { kind: 'stage-launch', id: 'plan' },
        uncertainty: 'outcome-unknown',
        evidence: [{ kind: 'launch-receipt', id: f.starts[0]?.operationId, state: 'available' }]
      }
    ]
  })
  expect(available(held)).toEqual(['inspect', 'reconcile', 'cancel'])
  expect(oneOffLaunchState(f.runs, f.run)?.state).toBe('unknown')

  f.scope.startWorker = startWorker
  const asked = f.starts.length
  await recoverRun(
    {
      runs: f.runs,
      engine: f.engine,
      scope: f.scope,
      clock: new BackgroundTickClock(0),
      guard: f.guard,
      caller: 'desktop'
    },
    projectKey,
    {
      runId: f.runId,
      itemId: held.items[0]!.id,
      version: held.items[0]!.version,
      action: 'reconcile'
    }
  )
  expect(f.starts[asked]).toEqual(f.starts[0])
  expect(f.starts).toHaveLength(asked + 2)
  expect((await recoveryOf(f)).items).toEqual([])
})

it('reports a check that a restart cut off, and one still running, differently', async () => {
  const f = new OneOffPipelineRun()
  await f.start({})
  let during: RecoveryState | undefined
  f.beforeCheck = async () => {
    during = await recoveryOf(f)
  }
  await f.handOver(0, `Made ${SECRET}`)
  expect(during?.items[0]).toMatchObject({ cause: 'check_running', uncertainty: 'none' })
  expect(during && available(during)).toEqual(['inspect', 'cancel'])

  const cut = new OneOffPipelineRun()
  await cut.start({ gate: shellGate })
  const { run } = cut
  run.stages.build!.status = 'checking-gate'
  cut.runs.commitRun(run, run.revision)
  const recovery = await recoveryOf(cut)
  expect(recovery.items[0]).toMatchObject({
    cause: 'check_interrupted',
    uncertainty: 'outcome-unknown',
    evidence: [{ kind: 'check-result', state: 'missing' }]
  })
  expect(available(recovery)).toEqual(['inspect', 'cancel', 'retry'])
})

it.each([
  ['a workstream it may no longer read', 'scope_denied', 'unreadable', 'inaccessible'],
  ['a workstream that is gone', 'not_found', 'unreadable', 'missing'],
  ['a workstream that does not answer', 'timed out', 'owner-unreachable', 'inaccessible']
])('names %s, and never calls the question answered', async (_name, reason, uncertainty, state) => {
  const f = await askedOwner()
  f.scope.decisionStatus = async () => {
    if (reason !== 'not_found') {
      throw new Error(reason)
    }
    return { status: 'unavailable', reason }
  }

  expect((await recoveryOf(f)).items).toMatchObject([
    {
      cause: 'question_unreadable',
      uncertainty,
      nextWake: { kind: 'unknown' },
      decisionId: f.pendingDecision?.decisionId,
      evidence: [{ kind: 'question', state }]
    }
  ])
})

/** An agent that never confirms its start, so Quirky ends up asking the owner. */
async function askedAboutStart() {
  const f = new OneOffPipelineRun()
  const { startWorker } = f.scope
  f.scope.startWorker = async (project, request) => {
    await startWorker(project, request)
    throw new Error('outcome unknown')
  }
  await f.start({ handoff: { policy: 'clean' } })
  while (!f.pendingDecision && f.starts.length < 10) {
    await f.tick()
  }
  return f
}

describe.each([
  ['a stage', askedOwner, 'question_open'],
  ['a start nobody confirmed', askedAboutStart, 'start_not_confirmed']
])('a question about %s', (_name, ask, sentCause) => {
  const stateWith = async (changes: Partial<StageWait>) => {
    const f = await ask()
    const { decisionStatus } = f.scope
    f.scope.decisionStatus = async (...args) => {
      const read = await decisionStatus(...args)
      return read.status === 'read'
        ? { ...read, decisions: read.decisions.map((entry) => ({ ...entry, ...changes })) }
        : read
    }
    return recoveryOf(f)
  }
  const retryOf = ({ items }: RecoveryState) =>
    items[0]?.actions.find(({ action }) => action === 'retry')

  it.each([
    ['refused', 'question_not_allowed', 'You need to allow Workstreams to ask you.', 'none'],
    ['no_inbox', 'question_in_workstreams', 'Answer in Workstreams.', 'none'],
    [null, 'question_in_workstreams', 'Answer in Workstreams.', 'none'],
    ['unreachable', 'question_unsent', 'Quirky will try again.', 'unknown']
  ] as const)('sends nobody to Needs You while it is %s', async (delivery, cause, text, wake) => {
    const recovery = await stateWith({ delivery })
    expect(recovery.items).toMatchObject([{ cause, nextWake: { kind: wake } }])
    expect(recovery.items[0]?.text).toContain(text)
    expect(JSON.stringify(recovery)).not.toContain('Answer in Needs You.')
    expect(retryOf(recovery)).toMatchObject({ available: false, reason: 'not-offered' })
  })

  it('sends the owner to Needs You once it is there, or on its way', async () => {
    for (const changes of [{}, { state: 'awaiting-liaison', delivery: null }] as const) {
      const recovery = await stateWith(changes)
      expect(recovery.items).toMatchObject([{ cause: sentCause }])
      expect(retryOf(recovery)).toMatchObject({ reason: 'answer-in-needs-you' })
    }
  })

  it('leaves it to the liaison, and to the run once it is answered', async () => {
    const withLiaison = await stateWith({
      state: 'awaiting-liaison',
      responder: 'liaison',
      respondBy: Date.parse('2026-12-24T10:00:00.000Z'),
      delivery: null
    })
    expect(withLiaison.items).toMatchObject([{ cause: 'question_with_liaison' }])
    const answered = await stateWith({ state: 'settled', responder: null, delivery: null })
    expect(answered.items).toMatchObject([{ cause: 'question_answered' }])
  })
})

it('counts an answer that arrives twice without moving the run, and never guesses for an old run', async () => {
  const f = await askedAboutPlan()
  await f.answer('approve')
  const page = await f.scope.changes(projectKey, { limit: 100 })
  const answer = page.events.find(({ kind }) => kind === 'scope.decision.settled')
  const { revision } = f.run
  await f.engine.handleScopeEvent(projectKey, answer!)
  expect(f.run.revision).toBe(revision)
  expect((await recoveryOf(f)).counters.duplicateSignals).toEqual({ state: 'counted', value: 1 })

  const { run } = f
  delete run.duplicateSignals
  f.runs.commitRun(run, run.revision)
  await f.engine.handleScopeEvent(projectKey, answer!)
  expect((await recoveryOf(f)).counters.duplicateSignals).toEqual({ state: 'unknown' })
})

it('counts nothing when one answer is read twice at the same moment', async () => {
  const f = await askedAboutPlan()
  f.workstreams.settleDecision({
    scopeId: f.run.scopeId,
    decisionId: f.pendingDecision!.decisionId,
    optionId: 'approve',
    text: null,
    settledBy: 'owner'
  })
  const deadline = Date.now() + 60_000
  await Promise.all([0, 1].map(() => syncScopeEvents(projectKey, f, deadline)))

  expect(f.run.stages.plan?.status).toBe('passed')
  expect((await recoveryOf(f)).counters.duplicateSignals).toEqual({ state: 'counted', value: 0 })
})

it('drops an old refusal in the launch and the recovery alike once a later agent started', async () => {
  const f = new OneOffPipelineRun()
  await f.start(
    {
      gate: { kind: 'reviewer' },
      rounds: { mode: 'check-then-fix', max: 3, check: { prompt: 'Review it.' }, fix: {} }
    },
    undefined,
    [{ id: 'plan', name: 'Plan', prompt: 'Plan it.', gate: approval }]
  )
  await f.engine.advanceStage(projectKey, { runId: f.runId, stageId: 'plan' })
  const { startWorker } = f.scope
  f.scope.startWorker = async (_project, { operationId }) => ({
    status: 'refused',
    operationId,
    code: 'peer_unreachable',
    reason: 'The reviewer was refused.'
  })
  await f.answer('approve')
  expect(oneOffLaunchState(f.runs, f.run)?.state).toBe('refused')
  expect((await recoveryOf(f)).items[0]?.cause).toBe('launch_refused')

  f.scope.startWorker = startWorker
  await f.reject(null, 'Not good enough.')
  await f.tick()
  await f.engine.advanceStage(projectKey, { runId: f.runId, stageId: 'build' })
  const due = await recoveryOf(f)
  expect(due.items[0]?.cause).toBe('launch_pending')
  expect(available(due)).toContain('reconcile')
  // starting the next agent would end the one that calls the tool.
  expect((await recoveryOf(f, undefined, 'tool')).items[0]?.actions).toContainEqual(
    expect.objectContaining({ action: 'reconcile', available: false, reason: 'in-progress' })
  )
  expect(oneOffLaunchState(f.runs, f.run)?.state).toBe('pending')
})

it('never carries what a prompt, a note, a refusal or a question says, or the lease', async () => {
  const lost = await lostStart()
  const asked = await askedOwner()
  const refused = new OneOffPipelineRun()
  await refused.start({}, undefined, [
    { id: 'plan', name: 'Plan', prompt: 'Plan it.', gate: approval }
  ])
  await refused.engine.advanceStage(projectKey, { runId: refused.runId, stageId: 'plan' })
  refused.scope.startWorker = async (_project, { operationId }) => ({
    status: 'refused',
    operationId,
    code: 'peer_unreachable',
    reason: SECRET
  })
  await refused.answer('approve')

  const shown = await Promise.all([lost, asked, refused].map((f) => recoveryOf(f)))
  expect(shown.map(({ items }) => items[0]?.cause)).toEqual([
    'launch_unconfirmed',
    'question_open',
    'launch_refused'
  ])
  const text = JSON.stringify(shown)
  expect(text).not.toContain(SECRET)
  for (const { run } of [lost, asked, refused]) {
    expect(text).not.toContain(run.lease?.token)
    expect(text).not.toContain(run.lease?.leaseId)
  }
})

it('says when background work is next due, that it is late, or that it cannot tell', () => {
  const clock = new BackgroundTickClock(0)
  expect(clock.nextWake(0)).toEqual({ kind: 'unknown' })
  clock.noteTick(0)
  const at = '1970-01-01T00:01:00.000Z'
  expect(clock.nextWake(119_999)).toEqual({ kind: 'scheduled', at })
  expect(clock.nextWake(120_000)).toEqual({ kind: 'overdue', since: at })
})
