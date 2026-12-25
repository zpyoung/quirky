import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { z } from 'zod'
import { STAGE_LAUNCH } from '../../../plugins/pipelines/src/engine/stage-launch-intent'
import {
  checkStageLaunch,
  UNCONFIRMED_LAUNCH
} from '../../../plugins/pipelines/src/one-off/one-off-launch-state'
import type { PipelineRunRecord } from '../../../plugins/pipelines/src/engine/run-state'
import { PipelineRunStore } from '../../../plugins/pipelines/src/engine/run-store'
import { PipelinesDb } from '../../../plugins/pipelines/src/store/pipelines-db'
import { WorkstreamsDb } from '../../../plugins/workstreams/src/store/workstreams-db'
import { recoveryHosts, type PluginRecoveryHost } from './plugin-recovery-host'
import {
  advanceStage,
  answerOnlyDecision,
  boundLaunch,
  callWorkstreams,
  createPipeline,
  gatedOneOff,
  LOCAL_FOLDER,
  LOCAL_WORKTREE,
  onlyRun,
  onlyWorkstream,
  PIPELINE,
  runBackgroundWork,
  startOneOff,
  WORK_TARGETS,
  type WorkTarget
} from './plugin-work-routes'
import { countWork, readRuns, readWorkstreams } from './work-counters'

const openHost = recoveryHosts()

async function hostWithPipeline(target: WorkTarget): Promise<PluginRecoveryHost> {
  const host = await openHost()
  await createPipeline(host, target.projectKey)
  return host
}

async function callPipelines(
  host: PluginRecoveryHost,
  target: WorkTarget,
  name: string,
  input: unknown
): Promise<unknown> {
  const { value } = z
    .object({ value: z.unknown() })
    .parse(
      await host.invoke(
        'pipelines',
        'tools.dispatch',
        { method: 'call', projectKey: target.projectKey, name, input },
        target.caller
      )
    )
  return value
}

function startInput(target: WorkTarget) {
  return {
    operationId: 'start-1',
    workspaceId: target.workspaceId,
    pipelineId: PIPELINE,
    goal: 'Check recovery'
  }
}

function withRuns<T>(host: PluginRecoveryHost, read: (runs: PipelineRunStore) => T): T {
  const db = new PipelinesDb(host.dataDirectory('pipelines'))
  try {
    return read(new PipelineRunStore(db))
  } finally {
    db.db.close()
  }
}

/** Rewrites the stored run as another writer would, moving its revision on. */
function changeRun(
  host: PluginRecoveryHost,
  projectKey: string,
  change: (run: PipelineRunRecord) => void
): void {
  const { runId } = onlyRun(host, projectKey)
  withRuns(host, (runs) => {
    const run = runs.getRun(projectKey, runId)!
    const revision = run.revision
    change(run)
    run.revision += 1
    runs.commitRun(run, revision)
  })
}

function launchReceipt(host: PluginRecoveryHost, projectKey: string) {
  const { runId, currentStageId } = onlyRun(host, projectKey)
  return withRuns(host, (runs) =>
    runs.findStageEffect(projectKey, STAGE_LAUNCH, { runId, stageId: currentStageId! }, [
      'executing',
      'unknown',
      'succeeded',
      'failed'
    ])
  )
}

function launchEvidence(host: PluginRecoveryHost, projectKey: string) {
  const { runId } = onlyRun(host, projectKey)
  return withRuns(host, (runs) =>
    runs.replay.ledger
      .records(projectKey, runId)
      .filter(({ record }) => record === 'attempt' || record === 'launch')
  )
}

function sessionsOpen(host: PluginRecoveryHost): boolean[] {
  return [...host.agents.sessions.values()].map((session) => session.open)
}

it.each(WORK_TARGETS)(
  'returns the same binding when a start is repeated before and after a restart in a $name',
  async (target) => {
    const host = await hostWithPipeline(target)
    await startOneOff(host, target, 'start-1')
    const { runId, currentStageId } = onlyRun(host, target.projectKey)
    const launch = boundLaunch(host, target.projectKey, runId, currentStageId!)
    expect(launch).toMatch(/^stage_/)

    await startOneOff(host, target, 'start-1')
    host.restart()
    await runBackgroundWork(host)
    expect(await startOneOff(host, target, 'start-1')).toMatchObject({ status: 'started' })

    expect(boundLaunch(host, target.projectKey, runId, currentStageId!)).toBe(launch)
    expect(countWork(host, target.projectKey)).toMatchObject({
      runsCreated: 1,
      sessionsBoundToRuns: 1,
      launchRequests: 1
    })
    expect(launchReceipt(host, target.projectKey)).toMatchObject({
      status: 'succeeded',
      result: { bound: 'bound' }
    })
    // a paired device never gets a path of this computer.
    const workspaceId =
      target.caller.kind === 'paired-device'
        ? target.workspaceId.replace(/\/.*/, '[redacted-path]')
        : target.workspaceId
    expect(await callPipelines(host, target, 'runs_get', { runId })).toMatchObject({
      launch: { state: 'confirmed', stageId: 'work', workspaceId }
    })
  }
)

it('starts nothing for a pipeline the workspace cannot run', async () => {
  const host = await openHost()
  await createPipeline(host, LOCAL_FOLDER.projectKey, 'feature')

  expect(await startOneOff(host, LOCAL_FOLDER, 'start-1')).toMatchObject({ status: 'refused' })
  expect(countWork(host, LOCAL_FOLDER.projectKey)).toMatchObject({
    runsCreated: 0,
    launchRequests: 0,
    sessionsStarted: 0
  })
})

it('takes a hand-over without a launch ID for a run saved by an earlier release', async () => {
  const host = await hostWithPipeline(LOCAL_WORKTREE)
  await startOneOff(host, LOCAL_WORKTREE, 'start-1')
  changeRun(host, LOCAL_WORKTREE.projectKey, (run) => {
    delete run.oneOff!.launchFence
  })

  await callPipelines(host, LOCAL_WORKTREE, 'stage_advance', {
    runId: onlyRun(host, LOCAL_WORKTREE.projectKey).runId,
    stageId: 'work'
  })

  expect(onlyRun(host, LOCAL_WORKTREE.projectKey).stages.work?.status).toBe('waiting-on-you')
})

it('binds the session once when the run changed while its agent started', async () => {
  const host = await hostWithPipeline(LOCAL_FOLDER)
  const held = host.boundaries.hold('quirky.workstreams sessions.launch answered')
  const starting = startOneOff(host, LOCAL_FOLDER, 'start-1')
  await held.reached
  changeRun(host, LOCAL_FOLDER.projectKey, () => {})
  held.release()

  expect(await starting).toMatchObject({ status: 'started' })
  expect(countWork(host, LOCAL_FOLDER.projectKey)).toMatchObject({
    sessionsBoundToRuns: 1,
    launchRequests: 1,
    sessionsStarted: 1
  })
})

it('binds nothing when the stage moved on while its agent started', async () => {
  const host = await hostWithPipeline(LOCAL_FOLDER)
  const held = host.boundaries.hold('quirky.workstreams sessions.launch answered')
  const starting = startOneOff(host, LOCAL_FOLDER, 'start-1')
  await held.reached
  changeRun(host, LOCAL_FOLDER.projectKey, (run) => {
    run.stages[run.currentStageId!]!.attempts += 1
  })
  held.release()
  await starting

  expect(countWork(host, LOCAL_FOLDER.projectKey)).toMatchObject({ sessionsBoundToRuns: 0 })
  expect(launchReceipt(host, LOCAL_FOLDER.projectKey)).toMatchObject({
    status: 'succeeded',
    result: { bound: 'superseded' }
  })
})

it('stops the agent that started for a run stopped in the meantime', async () => {
  const host = await hostWithPipeline(LOCAL_FOLDER)
  const held = host.boundaries.hold('agent.launchReplay performed')
  const starting = startOneOff(host, LOCAL_FOLDER, 'start-1')
  await held.reached
  await host.invoke('pipelines', 'panel.action', {
    projectKey: LOCAL_FOLDER.projectKey,
    action: 'oneOff.stop',
    payload: { runId: onlyRun(host, LOCAL_FOLDER.projectKey).runId }
  })
  held.release()
  await starting
  await runBackgroundWork(host)

  expect(countWork(host, LOCAL_FOLDER.projectKey)).toMatchObject({
    sessionsBoundToRuns: 0,
    sessionsStarted: 1
  })
  expect(sessionsOpen(host)).toEqual([false])
})

it('stops the agent that started after the project grant was revoked', async () => {
  const host = await hostWithPipeline(LOCAL_FOLDER)
  const held = host.boundaries.hold('agent.launchReplay performed')
  const starting = startOneOff(host, LOCAL_FOLDER, 'start-1').catch(() => null)
  await held.reached
  const scopes = host.plugin('workstreams').projectScopes!
  scopes.splice(scopes.indexOf(LOCAL_FOLDER.projectKey), 1)
  held.release()
  await starting
  await runBackgroundWork(host)

  expect(countWork(host, LOCAL_FOLDER.projectKey)).toMatchObject({
    sessionsBoundToRuns: 0,
    sessionsStarted: 1
  })
  expect(sessionsOpen(host)).toEqual([false])
})

it('refuses the same operation with other input and keeps the first outcome', async () => {
  const host = await hostWithPipeline(LOCAL_FOLDER)
  await startOneOff(host, LOCAL_FOLDER, 'start-1')
  const before = countWork(host, LOCAL_FOLDER.projectKey)

  for (const change of [{ goal: 'Something else' }, { pipelineId: 'other' }]) {
    expect(
      await callPipelines(host, LOCAL_FOLDER, 'one_off_start', {
        ...startInput(LOCAL_FOLDER),
        ...change
      })
    ).toMatchObject({ status: 'refused', code: 'operation_input_changed' })
  }

  expect(countWork(host, LOCAL_FOLDER.projectKey)).toEqual(before)
  expect(await startOneOff(host, LOCAL_FOLDER, 'start-1')).toMatchObject({ status: 'started' })
})

it('starts one run and one agent for the same operation asked by the tool and the panel', async () => {
  const host = await hostWithPipeline(LOCAL_FOLDER)
  const held = host.boundaries.hold('quirky.pipelines requests.send scope.acquire requested')
  const tool = startOneOff(host, LOCAL_FOLDER, 'start-1')
  await held.reached
  const panel = host.invoke('pipelines', 'panel.action', {
    projectKey: LOCAL_FOLDER.projectKey,
    action: 'oneOff.start',
    payload: startInput(LOCAL_FOLDER)
  })
  held.release()

  const [first, second] = await Promise.all([tool, panel])
  const runId = onlyRun(host, LOCAL_FOLDER.projectKey).runId
  expect(first).toMatchObject({ status: 'started', run: { runId } })
  expect(second).toMatchObject({ status: 'started', run: { runId } })
  expect(countWork(host, LOCAL_FOLDER.projectKey)).toMatchObject({
    launchRequests: 1,
    sessionsStarted: 1
  })
})

it('moves a stage only for the launch that is bound to it', async () => {
  const host = await hostWithPipeline(LOCAL_WORKTREE)
  await startOneOff(host, LOCAL_WORKTREE, 'start-1')
  const before = onlyRun(host, LOCAL_WORKTREE.projectKey)
  const hand = { runId: before.runId, stageId: 'work' }
  const launch = boundLaunch(host, LOCAL_WORKTREE.projectKey, before.runId, 'work')!

  for (const claimed of [{}, { launch: 'stage_of_another_run' }]) {
    expect(
      await callPipelines(host, LOCAL_WORKTREE, 'stage_advance', { ...hand, ...claimed })
    ).toMatchObject({ outcome: 'stale-discarded' })
    await expect(
      callPipelines(host, LOCAL_WORKTREE, 'stage_verdict', {
        ...hand,
        ...claimed,
        status: 'pass',
        summary: 'Looks right.'
      })
    ).rejects.toThrow('stage_worker_mismatch')
  }
  expect(onlyRun(host, LOCAL_WORKTREE.projectKey)).toEqual(before)

  await callPipelines(host, LOCAL_WORKTREE, 'stage_advance', { ...hand, launch })
  expect(onlyRun(host, LOCAL_WORKTREE.projectKey).stages.work?.status).toBe('waiting-on-you')
})

it('asks a worker whose launch is not confirmed to try again', async () => {
  const host = await hostWithPipeline(LOCAL_FOLDER)
  const lost = host.boundaries.arm('agent.launchReplay performed', 'reply')
  await startOneOff(host, LOCAL_FOLDER, 'start-1')
  await lost
  const run = onlyRun(host, LOCAL_FOLDER.projectKey)

  await expect(
    callPipelines(host, LOCAL_FOLDER, 'stage_advance', {
      runId: run.runId,
      stageId: 'work',
      launch: launchReceipt(host, LOCAL_FOLDER.projectKey)!.operationId
    })
  ).rejects.toThrow('stage_worker_unconfirmed')
  expect(onlyRun(host, LOCAL_FOLDER.projectKey)).toEqual(run)
})

it('starts the next agent once after a host exit before the earlier one was ended', async () => {
  const host = await openHost()
  await gatedOneOff(host, LOCAL_WORKTREE, 'feature')
  await answerOnlyDecision(host, LOCAL_WORKTREE.projectKey, 'approve')
  const lost = host.boundaries.arm('quirky.workstreams sessions.stop requested', 'host')
  const working = runBackgroundWork(host).catch(() => null)
  await lost
  host.restart()
  await working
  await runBackgroundWork(host)

  const { projectKey } = LOCAL_WORKTREE
  expect(countWork(host, projectKey)).toMatchObject({ sessionsStarted: 2, sessionsBoundToRuns: 2 })
  expect(launchReceipt(host, projectKey)).toMatchObject({ status: 'succeeded' })
  expect(sessionsOpen(host)).toEqual([false, true])
})

it('never reads an applied or manual run as having an agent', async () => {
  const host = await openHost()
  const { projectKey, caller } = LOCAL_WORKTREE
  await createPipeline(host, projectKey, 'feature')
  await callWorkstreams(
    host,
    projectKey,
    'workstreams_create',
    { operationId: 'create-1', name: 'Manual', goal: 'Check', launchOrchestrator: false },
    caller
  )
  await callPipelines(host, LOCAL_WORKTREE, 'runs_apply', {
    operationId: 'apply-1',
    scopeId: onlyWorkstream(host, projectKey).id,
    pipelineId: PIPELINE
  })
  await runBackgroundWork(host)

  const [run] = readRuns(host, projectKey)
  expect(
    await callPipelines(host, LOCAL_WORKTREE, 'runs_get', { runId: run!.runId })
  ).toMatchObject({ launch: null })
  expect(countWork(host, projectKey)).toMatchObject({
    sessionsBoundToRuns: 0,
    sessionsStarted: 0
  })
})

const STARTING = 'quirky.pipelines requests.send scope.report requested'
const ASKING = 'quirky.pipelines requests.send scope.startWorker requested'
const ANSWER = 'quirky.pipelines requests.send scope.startWorker answered'
const REFUSAL = {
  available: true,
  result: { status: 'refused', operationId: 'refused', code: 'scope_denied', reason: 'Not now.' }
}

/** Holds a start and a background tick so both send the stage's one launch, the tick first. */
async function sendTwice(host: PluginRecoveryHost) {
  const saved = host.boundaries.hold(STARTING)
  const starting = startOneOff(host, LOCAL_FOLDER, 'start-1')
  await saved.reached
  const tick = host.boundaries.hold(ASKING)
  const ticking = host.runJob('pipelines')
  await tick.reached
  const start = host.boundaries.hold(ASKING)
  saved.release()
  await start.reached
  return { starting, ticking, tick, start }
}

it('stays readable when both sends of one launch are refused', async () => {
  const host = await hostWithPipeline(LOCAL_FOLDER)
  host.intercepts.set('quirky.pipelines requests.send scope.startWorker', () => REFUSAL)
  const { starting, ticking, tick, start } = await sendTwice(host)
  tick.release()
  await ticking
  start.release()

  expect(await starting).toMatchObject({ status: 'refused', code: 'one_off_stage_agent_refused' })
  expect(launchReceipt(host, LOCAL_FOLDER.projectKey)).toMatchObject({ status: 'failed' })
  const { runId } = onlyRun(host, LOCAL_FOLDER.projectKey)
  expect(await callPipelines(host, LOCAL_FOLDER, 'runs_get', { runId })).toMatchObject({
    run: { runId }
  })
})

it('keeps a bound launch settled when the other send loses its answer', async () => {
  const host = await hostWithPipeline(LOCAL_FOLDER)
  const { starting, ticking, tick, start } = await sendTwice(host)
  start.release()
  expect(await starting).toMatchObject({ status: 'started' })
  const lost = host.boundaries.arm(ANSWER, 'reply')
  tick.release()
  await lost
  await ticking

  expect(launchReceipt(host, LOCAL_FOLDER.projectKey)).toMatchObject({ status: 'succeeded' })
  const { runId } = onlyRun(host, LOCAL_FOLDER.projectKey)
  expect(await callPipelines(host, LOCAL_FOLDER, 'runs_get', { runId })).toMatchObject({
    launch: { state: 'confirmed' }
  })
})

/** A one-off whose launch reached the agent and lost the answer. */
async function unansweredStart(target: WorkTarget, starter: 'blank' | 'feature' = 'blank') {
  const host = await openHost()
  await createPipeline(host, target.projectKey, starter)
  const lost = host.boundaries.arm('agent.launchReplay performed', 'reply')
  await startOneOff(host, target, 'start-1')
  await lost
  return host
}

it('holds an unreadable saved launch without stopping the job or hiding the run', async () => {
  const host = await unansweredStart(LOCAL_FOLDER)
  const db = new PipelinesDb(host.dataDirectory('pipelines'))
  db.db
    .exec(`UPDATE effect_receipts SET payload_json = json_remove(payload_json, '$.request.prompt')
              WHERE kind = '${STAGE_LAUNCH}'`)
  db.db.close()
  const before = countWork(host, LOCAL_FOLDER.projectKey)

  await runBackgroundWork(host)

  expect(countWork(host, LOCAL_FOLDER.projectKey)).toEqual(before)
  const { runId } = onlyRun(host, LOCAL_FOLDER.projectKey)
  expect(await callPipelines(host, LOCAL_FOLDER, 'runs_get', { runId })).toMatchObject({
    launch: { state: 'unknown' }
  })
  await host.invoke('pipelines', 'panel.action', {
    projectKey: LOCAL_FOLDER.projectKey,
    action: 'oneOff.stop',
    payload: { runId }
  })
  expect(onlyRun(host, LOCAL_FOLDER.projectKey).status).toBe('stopped')
})

it('keeps an unanswered launch unknown when a later send is refused', async () => {
  const host = await unansweredStart(LOCAL_FOLDER)
  const send = 'quirky.pipelines requests.send scope.startWorker'
  host.intercepts.set(send, () => REFUSAL)
  await runBackgroundWork(host)
  expect(launchReceipt(host, LOCAL_FOLDER.projectKey)).toMatchObject({ status: 'unknown' })

  host.intercepts.delete(send)
  host.agents.deliverLaunchEvidence()
  await runBackgroundWork(host)
  expect(countWork(host, LOCAL_FOLDER.projectKey)).toMatchObject({
    sessionsStarted: 1,
    sessionsBoundToRuns: 1
  })
  // one launch is one attempt in the replay evidence, however often it was sent.
  const [attempt, launch, ...rest] = launchEvidence(host, LOCAL_FOLDER.projectKey)
  expect(attempt).toMatchObject({ record: 'attempt', parent: null })
  expect(launch).toMatchObject({
    record: 'launch',
    outcome: 'started',
    attemptKey: attempt!.key
  })
  expect(rest).toEqual([])
})

it('does not let the owner move a stage past an agent that may be running', async () => {
  const host = await unansweredStart(LOCAL_WORKTREE, 'feature')
  const { runId } = onlyRun(host, LOCAL_WORKTREE.projectKey)

  await expect(
    host.invoke('pipelines', 'panel.action', {
      projectKey: LOCAL_WORKTREE.projectKey,
      action: 'run.advance',
      payload: { runId, stageId: 'discovery' }
    })
  ).rejects.toThrow('stage_worker_unconfirmed')
  await runBackgroundWork(host)
  host.agents.deliverLaunchEvidence()
  await runBackgroundWork(host)

  expect(sessionsOpen(host)).toEqual([true])
  expect(countWork(host, LOCAL_WORKTREE.projectKey)).toMatchObject({ sessionsBoundToRuns: 1 })
})

const HOST_CLOSES: {
  name: string
  close: (host: PluginRecoveryHost) => () => void
}[] = [
  {
    name: 'the project grant is revoked and restored',
    close: (host) => {
      const scopes = host.plugin('workstreams').projectScopes!
      scopes.splice(scopes.indexOf(LOCAL_FOLDER.projectKey), 1)
      return () => scopes.push(LOCAL_FOLDER.projectKey)
    }
  },
  { name: 'Workstreams is reloaded', close: (host) => host.disable('workstreams') }
]

it.each(HOST_CLOSES)(
  'starts another agent when the host closed the first one because $name',
  async ({ close }) => {
    const host = await hostWithPipeline(LOCAL_FOLDER)
    const held = host.boundaries.hold('agent.launchReplay performed')
    const starting = startOneOff(host, LOCAL_FOLDER, 'start-1').catch(() => null)
    await held.reached
    const restore = close(host)
    held.release()
    await vi.waitFor(() => expect(sessionsOpen(host)).toEqual([false]))
    await starting
    restore()
    await runBackgroundWork(host)

    expect(sessionsOpen(host)).toEqual([false, true])
    const { runId, currentStageId } = onlyRun(host, LOCAL_FOLDER.projectKey)
    const bound = onlyRun(host, LOCAL_FOLDER.projectKey).stages[currentStageId!]!.sessions
    expect(bound.map((s) => s.sessionId)).toEqual(['host-session-2'])
    expect(await callPipelines(host, LOCAL_FOLDER, 'runs_get', { runId })).toMatchObject({
      launch: { state: 'confirmed', sessionId: 'host-session-2' }
    })
  }
)

it('refuses a goal too long for a stage brief before it takes the workspace', async () => {
  const host = await hostWithPipeline(LOCAL_FOLDER)

  expect(
    await callPipelines(host, LOCAL_FOLDER, 'one_off_start', {
      ...startInput(LOCAL_FOLDER),
      goal: 'x'.repeat(33_000)
    })
  ).toMatchObject({ status: 'refused', code: 'one_off_goal_too_long' })

  expect(readRuns(host, LOCAL_FOLDER.projectKey)).toEqual([])
  expect(readWorkstreams(host, LOCAL_FOLDER.projectKey)).toEqual([])
})

const ISSUE_START = {
  operationId: 'start-1',
  workspace: LOCAL_WORKTREE.workspaceId,
  brief: 'Check recovery',
  tracker: { namespace: 'quirky.issues', id: 'QRK-1' }
}

function fromIssues(host: PluginRecoveryHost, name: string, input: unknown, version = 1) {
  return host.request('issues', {
    pluginKey: 'quirky.pipelines',
    name,
    version,
    projectKey: LOCAL_WORKTREE.projectKey,
    input
  })
}

function startFromIssues(host: PluginRecoveryHost, change: object = {}, version = 1) {
  const approval = { subject: 'owner', digest: 'a'.repeat(64), expiresAt: Date.now() + 600_000 }
  return fromIssues(host, 'runs.start', { ...ISSUE_START, approval, ...change }, version)
}

const REVIEWED = 'Check recovery, with the whole description the owner reviewed'

/** Version 2 of `operations.get`, checked to be version 1 with `launch` added. */
async function launchFromIssues(host: PluginRecoveryHost) {
  const query = { operationId: ISSUE_START.operationId }
  const first = await fromIssues(host, 'operations.get', query)
  const { launch, ...rest } = z
    .looseObject({ launch: z.looseObject({ state: z.string() }) })
    .parse(await fromIssues(host, 'operations.get', query, 2))
  expect(rest).toEqual(first)
  expect(first).not.toHaveProperty('launch')
  return launch
}

it('refuses other input under one runs.start ID while it runs and after', async () => {
  const host = await openHost()
  const held = host.boundaries.hold('agent.launchReplay performed')
  const starting = startFromIssues(host)
  await held.reached
  const other = { brief: 'Changed brief', tracker: { namespace: 'quirky.issues', id: 'QRK-2' } }
  const refused = { status: 'refused', reason: 'operation_input_changed' }

  expect(await startFromIssues(host, other)).toMatchObject(refused)
  held.release()
  expect(await starting).toMatchObject({ status: 'committed' })
  expect(await startFromIssues(host, other)).toMatchObject(refused)
})

it('saves the reviewed brief from runs.start version 2 and says its agent is bound', async () => {
  const host = await hostWithPipeline(LOCAL_WORKTREE)
  const started = await startFromIssues(host, { prompt: REVIEWED }, 2)

  expect(started).toMatchObject({
    status: 'committed',
    launch: { state: 'confirmed', sessionId: 'host-session-1' }
  })
  expect(onlyRun(host, LOCAL_WORKTREE.projectKey).oneOff?.goal).toBe(REVIEWED)
  expect(await startFromIssues(host, { prompt: REVIEWED }, 2)).toEqual(started)
  const changed = { status: 'refused', reason: 'operation_input_changed' }
  expect(await startFromIssues(host, { prompt: 'Other text' }, 2)).toMatchObject(changed)
  expect(await startFromIssues(host)).toMatchObject(changed)
  expect(countWork(host, LOCAL_WORKTREE.projectKey)).toMatchObject({
    runsCreated: 1,
    launchRequests: 1
  })
})

it('answers each caller of one pending start in its own version', async () => {
  const host = await hostWithPipeline(LOCAL_WORKTREE)
  const held = host.boundaries.hold('agent.launchReplay performed')
  const starting = startFromIssues(host, { prompt: ISSUE_START.brief }, 2)
  await held.reached
  const again = startFromIssues(host)
  held.release()

  expect(await starting).toHaveProperty('launch.state', 'confirmed')
  expect(await again).toMatchObject({ status: 'committed' })
  expect(await again).not.toHaveProperty('launch')
})

it('keeps the prompt out of a refused version 2 start and refuses it on version 1', async () => {
  const host = await hostWithPipeline(LOCAL_WORKTREE)
  const expired = { subject: 'owner', digest: 'a'.repeat(64), expiresAt: 1 }

  expect(await startFromIssues(host, { prompt: REVIEWED, approval: expired }, 2)).toMatchObject({
    status: 'refused',
    reason: 'approval_expired'
  })
  const db = new PipelinesDb(host.dataDirectory('pipelines'))
  const receipts = JSON.stringify(db.db.prepare('SELECT * FROM effect_receipts').all())
  db.db.close()
  expect(receipts).toContain('approval_expired')
  expect(receipts).not.toContain(REVIEWED)
  await expect(startFromIssues(host, { operationId: 'start-2', prompt: REVIEWED })).rejects.toThrow(
    'prompt'
  )
  expect(readRuns(host, LOCAL_WORKTREE.projectKey)).toEqual([])
})

it('refuses other requirements under one runs.start version 2 ID', async () => {
  const host = await openHost()
  const start = (change: object) => startFromIssues(host, change, 2)
  const acceptanceCriteria = 'It works offline.'

  expect(await start({ acceptanceCriteria })).toMatchObject({ status: 'committed' })
  expect(await start({ acceptanceCriteria })).toMatchObject({ status: 'committed' })
  expect(await start({ acceptanceCriteria: 'It works.' })).toMatchObject({
    status: 'refused',
    reason: 'operation_input_changed'
  })
})

it('reports each launch state in operations.get version 2 only', async () => {
  const host = await openHost()
  const lost = host.boundaries.arm('agent.launchReplay performed', 'reply')
  await startFromIssues(host)
  await lost
  expect(await launchFromIssues(host)).toMatchObject({ state: 'unknown' })

  host.agents.deliverLaunchEvidence()
  await runBackgroundWork(host)
  expect(await launchFromIssues(host)).toMatchObject({
    state: 'confirmed',
    sessionId: 'host-session-1'
  })

  const { runId } = onlyRun(host, LOCAL_WORKTREE.projectKey)
  await host.invoke('pipelines', 'panel.action', {
    projectKey: LOCAL_WORKTREE.projectKey,
    action: 'oneOff.stop',
    payload: { runId }
  })
  expect(await launchFromIssues(host)).toEqual({ state: 'saved' })
})

it('reports the launch of a stage whose ID has a space in it', async () => {
  const host = await openHost()
  const { projectKey } = LOCAL_WORKTREE
  const edit = (action: string, payload: object) =>
    host.invoke('pipelines', 'panel.action', { projectKey, action, payload })
  const { definition } = z
    .object({ definition: z.looseObject({ stages: z.array(z.looseObject({})) }) })
    .parse(await edit('definition.create', { id: 'spaced', name: 'Spaced', starter: 'blank' }))
  const stages = definition.stages.map((stage) => ({ ...stage, id: 'first draft' }))
  const { digest } = z.object({ digest: z.string() }).parse(
    await edit('definition.saveDefinition', {
      definition: { ...definition, stages },
      expectedRevision: 1
    })
  )

  await startFromIssues(host, { definition: { id: 'spaced', revision: 2, digest } })

  expect(await launchFromIssues(host)).toMatchObject({
    state: 'confirmed',
    stageId: 'first draft'
  })
})

// 66,000 bytes in under 32,768 characters: an agent start takes the text, the host's request doesn't.
const WIDE_GOAL = '検'.repeat(22_000)

it('refuses a goal too large in bytes before it takes the workspace', async () => {
  const host = await hostWithPipeline(LOCAL_FOLDER)

  expect(
    await callPipelines(host, LOCAL_FOLDER, 'one_off_start', {
      ...startInput(LOCAL_FOLDER),
      goal: WIDE_GOAL
    })
  ).toMatchObject({ status: 'refused', code: 'one_off_goal_too_long' })
  expect(readRuns(host, LOCAL_FOLDER.projectKey)).toEqual([])
  expect(readWorkstreams(host, LOCAL_FOLDER.projectKey)).toEqual([])
  expect(countWork(host, LOCAL_FOLDER.projectKey)).toMatchObject({ launchRequests: 0 })
})

it.each([
  { size: 'characters', goal: 'x'.repeat(33_000) },
  { size: 'bytes', goal: WIDE_GOAL }
])('refuses a saved run whose brief is too long in $size, and says why', async ({ goal }) => {
  const host = await openHost()
  const lost = host.boundaries.arm(STARTING, 'host')
  const starting = startFromIssues(host).catch(() => null)
  await lost
  host.restart()
  await starting
  expect(await launchFromIssues(host)).toMatchObject({ state: 'pending' })

  // a run saved by an earlier release was never checked for length.
  changeRun(host, LOCAL_WORKTREE.projectKey, (run) => {
    run.oneOff!.goal = goal
  })
  await runBackgroundWork(host)

  expect(await launchFromIssues(host)).toMatchObject({
    state: 'refused',
    reason: expect.stringContaining('prompt')
  })
  expect(countWork(host, LOCAL_WORKTREE.projectKey)).toMatchObject({ launchRequests: 0 })
})

/** Takes a one-off scope as Pipelines does and returns how to ask it for a worker. */
async function directScope(host: PluginRecoveryHost) {
  const send = (name: string, input: unknown) =>
    host.request('pipelines', {
      pluginKey: 'quirky.workstreams',
      name,
      version: 1,
      projectKey: LOCAL_FOLDER.projectKey,
      input
    })
  const { snapshot, lease } = z
    .object({
      snapshot: z.object({
        scopeId: z.string(),
        lifecycleEpoch: z.number(),
        membershipRevision: z.number(),
        members: z.array(z.object({ memberKey: z.string(), hostId: z.string() }))
      }),
      lease: z.object({ leaseId: z.string(), token: z.string() })
    })
    .parse(
      await send('scope.acquire', {
        mode: 'restricted-one-off',
        operationId: 'acquire-1',
        workspaceId: LOCAL_FOLDER.workspaceId,
        hostId: 'local',
        workspaceLabel: 'notes',
        goal: 'Check recovery',
        workerLimit: 1
      })
    )
  return (change: object = {}) =>
    send('scope.startWorker', {
      operationId: 'worker-1',
      leaseId: lease.leaseId,
      token: lease.token,
      scopeId: snapshot.scopeId,
      expectedEpoch: snapshot.lifecycleEpoch,
      expectedMembershipRevision: snapshot.membershipRevision,
      memberKey: snapshot.members[0]!.memberKey,
      hostId: 'local',
      role: 'work',
      agent: 'claude',
      prompt: 'Do the work',
      ...change
    })
}

it('takes a corrected request after a refusal, and no other input once one started', async () => {
  const host = await openHost()
  const startWorker = await directScope(host)

  expect(await startWorker({ agent: 'not-an-agent' })).toMatchObject({ status: 'refused' })
  expect(await startWorker()).toMatchObject({ status: 'started' })
  expect(await startWorker({ prompt: 'Do other work' })).toMatchObject({
    status: 'refused',
    reason: expect.stringContaining('different input')
  })
  expect(sessionsOpen(host)).toEqual([true])
})

const SCOPE_CHANGES = [
  {
    name: 'the member left',
    code: 'not_found',
    change: (ws: { members: unknown[] }) => {
      ws.members = []
    }
  },
  {
    name: 'the scope was reopened',
    code: 'epoch_mismatch',
    change: (ws: { lifecycleEpoch: number }) => {
      ws.lifecycleEpoch += 1
    }
  }
]

it.each(SCOPE_CHANGES)(
  'stops the agent and records nothing when $name while it started',
  async ({ code, change }) => {
    const host = await openHost()
    const startWorker = await directScope(host)
    const held = host.boundaries.hold('quirky.workstreams sessions.launch answered')
    const starting = startWorker()
    await held.reached
    const db = new WorkstreamsDb(join(host.dataDirectory('workstreams'), 'workstreams.db'))
    const ws = onlyWorkstream(host, LOCAL_FOLDER.projectKey)
    const revision = ws.revision
    change(ws)
    ws.revision += 1
    db.updateWorkstreamCas(ws, revision)
    db.close()
    held.release()

    expect(await starting).toMatchObject({ status: 'refused', code })
    expect(sessionsOpen(host)).toEqual([false])
    expect(onlyWorkstream(host, LOCAL_FOLDER.projectKey).sessions).toEqual([])
  }
)

it('takes the author and the reviewer launch on a review stage, and no other', async () => {
  const host = await hostWithPipeline(LOCAL_WORKTREE)
  await startOneOff(host, LOCAL_WORKTREE, 'start-1')
  const run = onlyRun(host, LOCAL_WORKTREE.projectKey)
  const [author] = run.stages.work!.sessions
  run.stages.work!.sessions.push({
    ...author!,
    sessionId: 'reviewer',
    role: 'check',
    launchOperationId: 'stage_reviewer'
  })
  const check = (launch: string) =>
    withRuns(host, (runs) => checkStageLaunch(runs, run, 'work', launch))

  run.definition.stages[0]!.gate = { kind: 'approval' }
  expect(check(author!.launchOperationId!)).toBe('stale')
  run.definition.stages[0]!.gate = { kind: 'reviewer' }
  expect(check(author!.launchOperationId!)).toBe('accepted')
  expect(check('stage_reviewer')).toBe('accepted')
  expect(check('stage_other')).toBe('stale')
})

it("takes a review only from the reviewer's launch, and records which session it was", async () => {
  const { projectKey } = LOCAL_WORKTREE
  const host = await openHost()
  const { runId } = await gatedOneOff(host, LOCAL_WORKTREE, 'feature')
  await answerOnlyDecision(host, projectKey, 'approve')
  await runBackgroundWork(host)
  const stage = () => onlyRun(host, projectKey).stages['tech-spec']!
  const review = () =>
    callPipelines(host, LOCAL_WORKTREE, 'stage_verdict', {
      runId,
      stageId: 'tech-spec',
      launch: boundLaunch(host, projectKey, runId, 'tech-spec'),
      status: 'fail',
      summary: 'tech.md names no file.'
    })

  expect(stage().sessions.at(-1)?.role).toBe('work')
  await expect(review()).rejects.toThrow('reviewer_is_author')
  expect(stage().verdicts).toEqual([])

  await advanceStage(host, LOCAL_WORKTREE, runId, 'tech-spec')
  await runBackgroundWork(host)
  const reviewer = stage().sessions.at(-1)!
  expect(reviewer.role).toBe('check')
  await review()
  expect(stage().verdicts).toMatchObject([
    { bySessionId: reviewer.sessionId, independenceUnchecked: true }
  ])
})

it('asks for attention only once a launch has been pending for minutes', async () => {
  const host = await hostWithPipeline(LOCAL_FOLDER)
  const held = host.boundaries.hold(ASKING)
  const starting = startOneOff(host, LOCAL_FOLDER, 'start-1')
  await held.reached
  const status = () =>
    host.request('issues', {
      pluginKey: 'quirky.pipelines',
      name: 'workflows.status',
      version: 1,
      projectKey: LOCAL_FOLDER.projectKey,
      input: {
        resource: {
          kind: 'one-off',
          workstreamId: onlyWorkstream(host, LOCAL_FOLDER.projectKey).id,
          label: PIPELINE
        }
      }
    })

  expect(await status()).toEqual({ state: 'running', attention: null })
  host.advance(181_000)
  // time alone proves nothing: Quirky may have been closed, with no tick to try again.
  expect(await status()).toEqual({ state: 'running', attention: null })
  // keeps the tick from starting it, so it is still pending afterwards.
  host.intercepts.set('quirky.pipelines requests.send scope.get', () => {
    throw new Error('peer_offline')
  })
  await host.runJob('pipelines')
  expect(await status()).toMatchObject({ attention: UNCONFIRMED_LAUNCH })
  host.intercepts.clear()

  held.release()
  await starting
})
