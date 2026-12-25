import type { RecoveryState } from '@quirky/plugin-sdk/recovery-state'
import { afterEach, expect, it } from 'vitest'
import { BackgroundTickClock } from '../../plugins/pipelines/src/engine/background-tick-clock'
import { describeRunRecovery } from '../../plugins/pipelines/src/engine/run-recovery-state'
import { readStageWaitStatus } from '../../plugins/pipelines/src/engine/stage-wait-status'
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
  clock = new BackgroundTickClock(0)
): Promise<RecoveryState> {
  return describeRunRecovery(f.runs, f.run, {
    caller: 'desktop',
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

it('keeps saying an agent may be at work after the run is stopped', async () => {
  const f = await lostStart()
  await f.engine.stopRun(projectKey, f.runId)

  expect(await recoveryOf(f)).toMatchObject({
    status: 'stopped',
    items: [],
    conversation: { state: 'unconfirmed', sessionId: null },
    counters: { unknownEffects: { state: 'counted', value: 1 } }
  })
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
