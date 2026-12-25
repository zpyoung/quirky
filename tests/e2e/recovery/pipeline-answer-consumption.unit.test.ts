import { join } from 'node:path'
import { expect, it } from 'vitest'
import { z } from 'zod'
import { decisionCorrelationId } from '../../../plugins/workstreams/src/domain/workstream-decision-dispatch'
import { WorkstreamsDb } from '../../../plugins/workstreams/src/store/workstreams-db'
import type { Loss } from './exit-boundaries'
import { FOLDER_PROJECT, recoveryHosts, type PluginRecoveryHost } from './plugin-recovery-host'
import {
  advanceStage,
  boundLaunch,
  answerOnlyDecision,
  callWorkstreams,
  createPipeline,
  gatedOneOff,
  LOCAL_FOLDER,
  LOCAL_WORKTREE,
  onlyDecision,
  onlyRun,
  onlyWorkstream,
  PIPELINE
} from './plugin-work-routes'
import {
  blockAnswerCursor,
  countWork,
  readAnswerCursor,
  readRuns,
  readWorkstreams,
  writeAnswerCursor
} from './work-counters'

const openHost = recoveryHosts()
const { projectKey } = LOCAL_WORKTREE

const FILED = 'quirky.pipelines requests.send scope.requestDecision answered'
const SHOWN = 'quirky.workstreams ownerApprovals.submit answered'
const ASKING = 'quirky.pipelines requests.send scope.requestDecision requested'
const READ = 'quirky.pipelines requests.send scope.changes answered'
const READING = 'quirky.pipelines requests.send scope.changes requested'
const USAGE = 'quirky.pipelines agentUsage.changes requested'

async function runDueJob(
  host: PluginRecoveryHost,
  name: 'pipelines' | 'workstreams' = 'pipelines'
): Promise<void> {
  host.advance(61_000)
  if (!(await host.runJob(name))) {
    throw new Error(`The ${name} job was not due`)
  }
}

/** The owner answers and Workstreams reads it, which puts the settlement on the feed. */
async function settle(
  host: PluginRecoveryHost,
  optionId: string,
  project = projectKey,
  scopeId?: string
): Promise<void> {
  await answerOnlyDecision(host, project, optionId, scopeId)
  await runDueJob(host, 'workstreams')
  expect(onlyDecision(host, project, scopeId)).toMatchObject({ state: 'settled' })
}

function calls(host: PluginRecoveryHost, boundary: string, since: number): number {
  return host.boundaries.trace.slice(since).filter((crossed) => crossed === boundary).length
}

function expectMovedOnce(host: PluginRecoveryHost, project = projectKey): void {
  const run = onlyRun(host, project)
  expect(run.currentStageId).toBe('tech-spec')
  expect(run.stages.discovery).toMatchObject({
    status: 'passed',
    decisions: [{ state: 'settled', optionId: 'approve' }]
  })
}

/** A Workstream nobody started an agent for, so only the background tick can act for its run. */
async function emptyWorkstream(host: PluginRecoveryHost, name: string): Promise<string> {
  await callWorkstreams(host, projectKey, 'workstreams_create', {
    operationId: `create-${name}`,
    name,
    goal: 'Check recovery',
    launchOrchestrator: false
  })
  const created = readWorkstreams(host, projectKey).find((entry) => entry.name === name)
  if (!created) {
    throw new Error(`Workstream ${name} was not created`)
  }
  return created.id
}

async function applyFeature(
  host: PluginRecoveryHost,
  scopeId: string,
  operationId: string
): Promise<string> {
  const { value } = z.object({ value: z.object({ runId: z.string() }) }).parse(
    await host.invoke(
      'pipelines',
      'tools.dispatch',
      {
        method: 'call',
        projectKey,
        name: 'runs_apply',
        input: { operationId, scopeId, pipelineId: PIPELINE }
      },
      LOCAL_WORKTREE.caller
    )
  )
  return value.runId
}

function runById(host: PluginRecoveryHost, runId: string) {
  const run = readRuns(host, projectKey).find((entry) => entry.runId === runId)
  if (!run) {
    throw new Error(`Missing run ${runId}`)
  }
  return run
}

it.each<Loss>(['worker', 'host', 'reply'])(
  'asks once and moves once after losing the %s when Workstreams has filed the question',
  async (loss) => {
    const host = await openHost()
    await createPipeline(host, projectKey, 'feature')
    const scopeId = await emptyWorkstream(host, 'Direct')
    const runId = await applyFeature(host, scopeId, 'apply-1')
    const lost = host.boundaries.arm(FILED, loss)
    const advanced = advanceStage(host, LOCAL_WORKTREE, runId, 'discovery').catch(() => null)
    await lost
    if (loss === 'host') {
      host.restart()
    }
    await advanced
    expect(runById(host, runId).stages.discovery?.decisions).toEqual([])
    if (loss === 'host') {
      // the restarted host has no card until Workstreams asks again.
      await runDueJob(host, 'workstreams')
    }

    await settle(host, 'approve')
    await runDueJob(host)
    await advanceStage(host, LOCAL_WORKTREE, runId, 'discovery')

    expectMovedOnce(host)
    expect(onlyWorkstream(host, projectKey).decisions).toHaveLength(1)
  }
)

it('sends a question that never arrived again from the tick, for a run that is not a one-off', async () => {
  const host = await openHost()
  await createPipeline(host, projectKey, 'feature')
  const scopeId = await emptyWorkstream(host, 'Direct')
  const runId = await applyFeature(host, scopeId, 'apply-1')
  const lost = host.boundaries.arm(ASKING, 'host')
  void advanceStage(host, LOCAL_WORKTREE, runId, 'discovery').catch(() => null)
  await lost
  host.restart()
  expect(onlyWorkstream(host, projectKey).decisions).toEqual([])

  await runDueJob(host)
  await runDueJob(host)

  expect(onlyDecision(host, projectKey)).toMatchObject({ state: 'waiting-on-you' })
  expect(runById(host, runId).stages.discovery).toMatchObject({
    filing: null,
    decisions: [{ state: 'pending' }]
  })
})

it('keeps an answer the tick applied while the filing reply was still on its way', async () => {
  const host = await openHost()
  await createPipeline(host, projectKey, 'feature')
  const scopeId = await emptyWorkstream(host, 'Direct')
  const runId = await applyFeature(host, scopeId, 'apply-1')
  const reply = host.boundaries.hold(FILED)
  const advanced = advanceStage(host, LOCAL_WORKTREE, runId, 'discovery')
  await reply.reached
  await settle(host, 'approve')
  await runDueJob(host)
  reply.release()
  await advanced
  await runDueJob(host)

  expectMovedOnce(host)
})

it('drops an unread answer on reopen, then applies the later one once', async () => {
  const host = await openHost()
  const run = await gatedOneOff(host)
  await settle(host, 'approve')
  const { id: decisionId } = onlyDecision(host, projectKey)
  await host.invoke('workstreams', 'panel.action', {
    projectKey,
    action: 'decision.reopen',
    payload: { workstreamId: run.scopeId, decisionId }
  })
  await runDueJob(host)
  expect(onlyRun(host, projectKey)).toEqual(run)

  await runDueJob(host, 'workstreams')
  await settle(host, 'send-back')
  await runDueJob(host)

  const after = onlyRun(host, projectKey)
  expect(after.stages.work).toMatchObject({
    status: 'open',
    decisions: [{ state: 'settled', optionId: 'send-back' }]
  })
  // one commit for the answer and one for the agent the sent-back stage was handed to
  expect(after.revision).toBe(run.revision + 2)
  expect(after.stages.work!.sessions).toHaveLength(2)
})

it('retracts only the reopened answer, and does not take the shorter feed for a reset one', () => {
  const db = new WorkstreamsDb(':memory:')
  try {
    for (const decisionId of ['kept', 'reopened']) {
      db.appendScopeEvent(
        projectKey,
        'scope',
        {
          eventId: `ev_${decisionId}`,
          scopeId: 'scope',
          lifecycleEpoch: 1,
          membershipRevision: 0,
          at: new Date().toISOString(),
          kind: 'scope.decision.settled',
          decisionId,
          correlationId: decisionId,
          optionId: 'approve',
          text: null,
          settledBy: 'owner',
          actor: 'owner'
        },
        Date.now()
      )
    }
    db.retractDecisionSettlements(projectKey, 'scope', 'reopened')

    expect(db.listScopeEvents(projectKey).events).toMatchObject([{ decisionId: 'kept' }])
    // the reader had already passed the retracted row, which was the newest.
    expect(db.listScopeEvents(projectKey, { cursor: '2' }).events).toEqual([])
  } finally {
    db.close()
  }
})

it('reads the feed again when the saved place is beyond it', async () => {
  const host = await openHost()
  await gatedOneOff(host, LOCAL_WORKTREE, 'feature')
  writeAnswerCursor(host, projectKey, '500')
  await settle(host, 'approve')
  await runDueJob(host)

  expectMovedOnce(host)
  expect(Number(readAnswerCursor(host, projectKey))).toBeLessThan(500)
})

it.each([
  ['text', 'answerText', 'x'.repeat(5000)],
  ['optionId', 'answerOptionId', 'x'.repeat(200)]
] as const)(
  'is not held up by an earlier answer whose %s is longer than the v1 page allows',
  async (field, stored, value) => {
    const host = await openHost()
    const run = await gatedOneOff(host, LOCAL_WORKTREE, 'feature')
    const other = await emptyWorkstream(host, 'Other')
    await callWorkstreams(host, projectKey, 'workstreams_decision_request', {
      id: other,
      question: 'Why?',
      operationId: 'ask-long'
    })
    await host.invoke('workstreams', 'panel.action', {
      projectKey,
      action: 'decision.answer',
      payload: {
        workstreamId: other,
        decisionId: onlyDecision(host, projectKey, other).id,
        [field]: value
      }
    })
    await settle(host, 'approve', projectKey, run.scopeId)
    await runDueJob(host)

    expectMovedOnce(host)
    expect(onlyDecision(host, projectKey, other)[stored]).toBe(value)
  }
)

it.each(['worker', 'host'] as const)(
  'keeps the card when the %s exits before the filing is saved and the lease then expires',
  async (loss) => {
    const host = await openHost()
    await createPipeline(host, projectKey, 'feature')
    const scopeId = await emptyWorkstream(host, 'Direct')
    const runId = await applyFeature(host, scopeId, 'apply-1')
    const lost = host.boundaries.arm(SHOWN, loss)
    const advanced = advanceStage(host, LOCAL_WORKTREE, runId, 'discovery').catch(() => null)
    await lost
    if (loss === 'host') {
      host.restart()
    }
    await advanced
    host.advance(61 * 60_000)
    await runDueJob(host, 'workstreams')
    await runDueJob(host)

    await settle(host, 'approve')
    await runDueJob(host)

    expectMovedOnce(host)
    expect(onlyWorkstream(host, projectKey).decisions).toHaveLength(1)
  }
)

it('reopens the stage when the refusal of a withdrawn card was lost', async () => {
  const host = await openHost()
  await createPipeline(host, projectKey, 'feature')
  const scopeId = await emptyWorkstream(host, 'Direct')
  const runId = await applyFeature(host, scopeId, 'apply-1')
  // the workstream stops while the card is being shown, so Workstreams withdraws it.
  const shown = host.boundaries.hold(SHOWN)
  const advanced = advanceStage(host, LOCAL_WORKTREE, runId, 'discovery').catch(() => null)
  await shown.reached
  const db = new WorkstreamsDb(join(host.dataDirectory('workstreams'), 'workstreams.db'))
  const saved = onlyWorkstream(host, projectKey)
  db.updateWorkstreamCas({ ...saved, status: 'stopped' }, saved.revision)
  db.close()
  const lost = host.boundaries.arm(FILED, 'reply')
  shown.release()
  await lost
  await advanced
  expect(onlyDecision(host, projectKey)).toMatchObject({ answeredBy: 'system' })

  await runDueJob(host)

  expect(runById(host, runId).stages.discovery).toMatchObject({
    status: 'open',
    filing: null,
    decisions: []
  })
})

it.each(['worker', 'host'] as const)(
  'moves a stage once when the %s exits after reading the answer and before applying it',
  async (loss) => {
    const host = await openHost()
    const before = await gatedOneOff(host, LOCAL_WORKTREE, 'feature')
    await settle(host, 'approve')
    host.advance(61_000)
    const lost = host.boundaries.arm(READ, loss)
    const interrupted = host.runJob('pipelines').catch(() => null)
    await lost
    if (loss === 'host') {
      host.restart()
    }
    await interrupted
    expect(onlyRun(host, projectKey)).toEqual(before)

    await runDueJob(host)
    expectMovedOnce(host)
  }
)

it.each(['worker', 'host'] as const)(
  'does not move a stage twice when the %s exits after the move is saved and before its cursor is',
  async (loss) => {
    const host = await openHost()
    await gatedOneOff(host, LOCAL_WORKTREE, 'feature')
    await settle(host, 'approve')
    const unblock = blockAnswerCursor(host)
    await runDueJob(host)
    const saved = onlyRun(host, projectKey)
    expectMovedOnce(host)
    expect(readAnswerCursor(host, projectKey)).toBeNull()
    if (loss === 'host') {
      host.restart()
    } else {
      host.killWorker('quirky.pipelines')
    }
    unblock()

    await runDueJob(host)

    expect(onlyRun(host, projectKey)).toEqual(saved)
    expect(readAnswerCursor(host, projectKey)).not.toBeNull()
    expect(countWork(host, projectKey)).toMatchObject({ sessionsStarted: 2 })
  }
)

it('changes no run when the whole feed is replayed after close and reopen at a new epoch', async () => {
  const host = await openHost()
  await createPipeline(host, projectKey, 'feature')
  const scopeId = await emptyWorkstream(host, 'Direct')
  const first = await applyFeature(host, scopeId, 'apply-1')
  await advanceStage(host, LOCAL_WORKTREE, first, 'discovery')
  await settle(host, 'approve')
  await runDueJob(host)
  // a close is refused while the run's lease is live.
  host.advance(61 * 60_000)
  const preview = z
    .object({ value: z.object({ previewId: z.string() }) })
    .parse(await callWorkstreams(host, projectKey, 'workstreams_close_preview', { id: scopeId }))
  await callWorkstreams(host, projectKey, 'workstreams_close_commit', {
    id: scopeId,
    previewId: preview.value.previewId,
    removeMemberKeys: []
  })
  await runDueJob(host)
  expect(runById(host, first).status).toBe('stopped')
  await host.invoke('workstreams', 'panel.action', {
    projectKey,
    action: 'workstream.reopen',
    payload: { workstreamId: scopeId }
  })
  const second = await applyFeature(host, scopeId, 'apply-2')
  expect(runById(host, second).scopeEpoch).toBe(2)
  const before = [runById(host, first), runById(host, second)]

  writeAnswerCursor(host, projectKey, null)
  await runDueJob(host)

  expect([runById(host, first), runById(host, second)]).toEqual(before)
})

/** Events no run cares about, saved by the provider's own writer. */
function appendUnrelatedEvents(host: PluginRecoveryHost, projects: string[], each: number): void {
  const db = new WorkstreamsDb(join(host.dataDirectory('workstreams'), 'workstreams.db'))
  try {
    for (let index = 0; index < each; index += 1) {
      for (const project of projects) {
        db.appendScopeEvent(
          project,
          'unrelated',
          {
            eventId: `ev_${index}_${project}`,
            scopeId: 'unrelated',
            lifecycleEpoch: 1,
            membershipRevision: 0,
            at: new Date().toISOString(),
            kind: 'scope.reopened'
          },
          Date.now()
        )
      }
    }
  } finally {
    db.close()
  }
}

it('reads past a page boundary for two interleaved projects in one tick', async () => {
  const host = await openHost()
  const targets = [LOCAL_WORKTREE, LOCAL_FOLDER]
  for (const target of targets) {
    await gatedOneOff(host, target)
  }
  appendUnrelatedEvents(host, [projectKey, FOLDER_PROJECT], 110)
  for (const target of targets) {
    await settle(host, 'approve', target.projectKey)
  }

  let mark = host.boundaries.trace.length
  await runDueJob(host)
  for (const target of targets) {
    expect(onlyRun(host, target.projectKey).status).toBe('completed')
  }
  // for each project: a full page, the rest, the finished scope's own closing, and an empty page.
  expect(calls(host, READING, mark)).toBe(8)

  mark = host.boundaries.trace.length
  await runDueJob(host)
  expect(calls(host, READING, mark)).toBe(2)
})

it('moves the run once when runs_get and the tick hold the same page', async () => {
  const host = await openHost()
  const before = await gatedOneOff(host)
  await settle(host, 'approve')
  host.advance(61_000)
  const first = host.boundaries.hold(READ)
  const tick = host.runJob('pipelines')
  await first.reached
  const second = host.boundaries.hold(READ)
  const read = host.invoke(
    'pipelines',
    'tools.dispatch',
    { method: 'call', projectKey, name: 'runs_get', input: { runId: before.runId } },
    LOCAL_WORKTREE.caller
  )
  await second.reached
  first.release()
  second.release()
  await Promise.all([tick, read])

  expect(onlyRun(host, projectKey)).toMatchObject({
    status: 'completed',
    revision: before.revision + 1
  })
})

it('applies a waiting answer once Workstreams returns, without looping while it is gone', async () => {
  const host = await openHost()
  const before = await gatedOneOff(host, LOCAL_WORKTREE, 'feature')
  await settle(host, 'approve')
  const restore = host.remove('workstreams')
  const mark = host.boundaries.trace.length

  await runDueJob(host)

  // one attempt for each of the two granted projects, and usage still asked for.
  expect(calls(host, READING, mark)).toBe(2)
  expect(calls(host, USAGE, mark)).toBeGreaterThan(0)
  expect(readAnswerCursor(host, projectKey)).toBeNull()
  expect(onlyRun(host, projectKey)).toEqual(before)
  restore()
  await runDueJob(host)
  expectMovedOnce(host)
})

it('applies an answer settled while Pipelines was removed', async () => {
  const host = await openHost()
  await gatedOneOff(host, LOCAL_WORKTREE, 'feature')
  const restore = host.remove('pipelines')
  await settle(host, 'approve')
  restore()
  await runDueJob(host)

  expectMovedOnce(host)
})

it('applies an answer given hours later, and starts the next agent on a renewed lease', async () => {
  const host = await openHost()
  await gatedOneOff(host, LOCAL_WORKTREE, 'feature')
  host.advance(3 * 60 * 60_000)
  await settle(host, 'approve')
  await runDueJob(host)
  await runDueJob(host)

  expectMovedOnce(host)
  expect(countWork(host, projectKey)).toMatchObject({ sessionsStarted: 2 })
})

it('replaces an approval given after the lease expired on a commit that has moved', async () => {
  const host = await openHost()
  const { runId, scopeId } = await gatedOneOff(host, LOCAL_WORKTREE, 'feature')
  const newest = () => onlyWorkstream(host, projectKey).decisions.at(-1)!
  /** The owner answers the newest card and both background jobs run. */
  const answerNewest = async () => {
    await host.answer(host.questionCard(projectKey, decisionCorrelationId(newest())), 'approve')
    await runDueJob(host, 'workstreams')
    await runDueJob(host)
  }
  await answerNewest()
  await advanceStage(host, LOCAL_WORKTREE, runId, 'tech-spec')
  await runDueJob(host)
  await host.invoke(
    'pipelines',
    'tools.dispatch',
    {
      method: 'call',
      projectKey,
      name: 'stage_verdict',
      input: {
        runId,
        stageId: 'tech-spec',
        launch: boundLaunch(host, projectKey, runId, 'tech-spec'),
        status: 'pass',
        summary: 'Looks right.'
      }
    },
    LOCAL_WORKTREE.caller
  )
  await advanceStage(host, LOCAL_WORKTREE, runId, 'tech-spec')
  host.advance(3 * 60 * 60_000)
  host.headOid = 'b'.repeat(40)

  await answerNewest()
  expect(runById(host, runId).currentStageId).toBe('tech-spec')
  expect(newest()).toMatchObject({ state: 'waiting-on-you' })
  expect(newest().question).toContain('your approval was not applied')

  await answerNewest()

  expect(runById(host, runId).currentStageId).toBe('implement')
  expect(onlyWorkstream(host, projectKey, scopeId).decisions).toHaveLength(3)
})

it('still asks for usage when the Workstreams feed uses up the scope time', async () => {
  const host = await openHost()
  await createPipeline(host, projectKey)
  const slow = host.boundaries.hold(READING)
  const mark = host.boundaries.trace.length
  host.advance(61_000)
  const tick = host.runJob('pipelines')
  await slow.reached
  host.advance(21_000)
  slow.release()
  await tick

  expect(calls(host, USAGE, mark)).toBeGreaterThan(0)
})

// The reply an earlier Workstreams gives: it never restarts a place beyond its feed. v1 is unchanged.
it('asks an older Workstreams once a tick when it only echoes the saved place', async () => {
  const host = await openHost()
  const before = await gatedOneOff(host, LOCAL_WORKTREE, 'feature')
  writeAnswerCursor(host, projectKey, '500')
  writeAnswerCursor(host, FOLDER_PROJECT, '500')
  await settle(host, 'approve')
  host.intercepts.set('quirky.pipelines requests.send scope.changes', () => ({
    available: true,
    result: { events: [], cursor: '500' }
  }))
  const mark = host.boundaries.trace.length

  await runDueJob(host)
  await runDueJob(host)

  expect(calls(host, READING, mark)).toBe(4)
  expect(onlyRun(host, projectKey)).toEqual(before)
  host.intercepts.clear()
  await runDueJob(host)
  expectMovedOnce(host)
})

it('files one card once the host can reach the owner again', async () => {
  const host = await openHost()
  await createPipeline(host, projectKey, 'feature')
  const scopeId = await emptyWorkstream(host, 'Direct')
  const runId = await applyFeature(host, scopeId, 'apply-1')
  host.intercepts.set('quirky.workstreams ownerApprovals.submit', () => {
    throw new Error('owner_approvals_unavailable')
  })
  await advanceStage(host, LOCAL_WORKTREE, runId, 'discovery').catch(() => null)
  await runDueJob(host)
  expect(onlyWorkstream(host, projectKey).decisions).toEqual([])
  expect(runById(host, runId).stages.discovery?.decisions).toEqual([])

  host.intercepts.clear()
  await runDueJob(host)
  await settle(host, 'approve')
  await runDueJob(host)

  expectMovedOnce(host)
  expect(onlyWorkstream(host, projectKey).decisions).toHaveLength(1)
})
