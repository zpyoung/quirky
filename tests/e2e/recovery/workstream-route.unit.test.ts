import { expect, it } from 'vitest'
import { z } from 'zod'
import { LAUNCH_EXITS, type Loss } from './exit-boundaries'
import { recoveryHosts, type PluginRecoveryHost } from './plugin-recovery-host'
import {
  approveIssueWork,
  callWorkstreams,
  createPipeline,
  launchStageWorker,
  LOCAL_WORKTREE,
  offerIssueWork,
  readIssueRun,
  runBackgroundWork,
  runIssuesJob,
  startOneOffByHand
} from './plugin-work-routes'
import { recordObservation } from './recovery-observation'
import { countWork, readRuns, readWorkstreams } from './work-counters'

const openHost = recoveryHosts()
const { projectKey, caller } = LOCAL_WORKTREE
const owner = 'plugin folder'

function createWorkstream(host: PluginRecoveryHost): Promise<unknown> {
  return callWorkstreams(host, projectKey, 'workstreams_create', {
    operationId: 'create-1',
    name: 'Direct',
    goal: 'Check recovery',
    launchOrchestrator: true
  })
}

function onlyWorkstream(host: PluginRecoveryHost) {
  const [workstream, extra] = readWorkstreams(host, projectKey)
  if (!workstream || extra) {
    throw new Error('Expected one Workstream')
  }
  return workstream
}

function onlyDecision(host: PluginRecoveryHost) {
  const [decision, extra] = onlyWorkstream(host).decisions
  if (!decision || extra) {
    throw new Error('Expected one decision')
  }
  return decision
}

function answer(host: PluginRecoveryHost, optionId: string) {
  return host.approvals.resolve({
    pluginKey: 'quirky.workstreams',
    projectKey,
    correlationId: onlyDecision(host).id,
    optionId,
    actor: 'owner'
  })
}

/** Creation answers before its orchestrator starts, so wait for the saved outcome. */
async function orchestratorSaved(host: PluginRecoveryHost): Promise<void> {
  const deadline = performance.now() + 10_000
  while (onlyWorkstream(host).revision === 1) {
    if (performance.now() > deadline) {
      throw new Error('The orchestrator outcome was never saved')
    }
    await new Promise((resolve) => setImmediate(resolve))
  }
}

it('starts one bound orchestrator, and no Pipeline run, for a direct Workstream', async () => {
  const host = await openHost()
  await createWorkstream(host)
  await orchestratorSaved(host)
  await createWorkstream(host)
  await runBackgroundWork(host)

  const counters = countWork(host, projectKey)
  expect(counters).toEqual({
    runsCreated: 0,
    sessionsBoundToRuns: 0,
    sessionsBoundToWorkstreams: 1,
    launchRequests: 1,
    sessionsStarted: 1,
    promptsDelivered: 0
  })
  recordObservation({
    request: 'direct Workstream',
    owner,
    exit: 'none',
    lost: 'none',
    outcome: 'one bound orchestrator',
    counters
  })
})

it.each(LAUNCH_EXITS)(
  'starts no second orchestrator after a host exit $point',
  async ({ point, boundary }) => {
    const host = await openHost()
    const exited = host.boundaries.arm(boundary, 'host')
    const created = createWorkstream(host).catch(() => null)
    await exited
    host.restart()
    await created
    await runBackgroundWork(host)
    await createWorkstream(host)
    await runBackgroundWork(host)

    // Nothing records that startup was interrupted, so it still reads as starting.
    expect(onlyWorkstream(host)).toMatchObject({
      status: 'active',
      stopReason: null,
      orchestratorSessionId: null
    })
    const counters = countWork(host, projectKey)
    const started = point === 'after the side effect' || point === 'before acknowledgement' ? 1 : 0
    expect(counters).toMatchObject({
      launchRequests: point === 'before intent' ? 0 : 1,
      sessionsStarted: started,
      sessionsBoundToWorkstreams: 0
    })
    recordObservation({
      request: 'direct Workstream',
      owner,
      exit: point,
      lost: 'host',
      outcome: started
        ? 'one session runs unbound, still reads as starting'
        : 'nothing started, still reads as starting',
      counters
    })
  }
)

it('stops a direct Workstream whose launch answer is lost, and names the doubt', async () => {
  const host = await openHost()
  const lost = host.boundaries.arm('agent.launchReplay performed', 'reply')
  await createWorkstream(host)
  await lost
  await orchestratorSaved(host)
  await runBackgroundWork(host)

  expect(onlyWorkstream(host)).toMatchObject({
    status: 'stopped',
    stopReason: expect.stringContaining('could not be confirmed')
  })
  const counters = countWork(host, projectKey)
  expect(counters).toMatchObject({ launchRequests: 1, sessionsStarted: 1 })
  recordObservation({
    request: 'direct Workstream',
    owner,
    exit: 'after the side effect',
    lost: 'reply',
    outcome: 'stopped, asks to check running sessions',
    counters
  })
})

async function askedWorkstream(): Promise<PluginRecoveryHost> {
  const host = await openHost()
  await createWorkstream(host)
  await orchestratorSaved(host)
  await callWorkstreams(host, projectKey, 'workstreams_decision_request', {
    id: onlyWorkstream(host).id,
    question: 'Ship it?',
    operationId: 'ask-1',
    floor: 'irreversible',
    options: [
      { id: 'yes', label: 'Yes' },
      { id: 'no', label: 'No' }
    ]
  })
  return host
}

it('loses an accepted answer when the host exits before Workstreams reads it', async () => {
  const host = await askedWorkstream()
  expect(answer(host, 'yes')).toMatchObject({ ok: true })
  host.restart()
  await runBackgroundWork(host)

  expect(onlyDecision(host)).toMatchObject({ state: 'waiting-on-you', answerOptionId: null })
  // Nothing files the question again, so the owner has no card to answer either.
  expect(answer(host, 'yes')).toEqual({ ok: false, reason: 'not_found' })
  const counters = countWork(host, projectKey)
  expect(counters.promptsDelivered).toBe(0)
  recordObservation({
    request: 'owner answer',
    owner,
    exit: 'after acceptance, before consumption',
    lost: 'host',
    outcome: 'answer lost, question still open with no card',
    counters
  })
})

const SEND_EXITS: { point: string; boundary: string; loss: Loss }[] = [
  {
    point: 'before intent',
    boundary: 'quirky.workstreams sessions.send requested',
    loss: 'host'
  },
  { point: 'after intent', boundary: 'agent.send requested', loss: 'host' },
  { point: 'after the side effect', boundary: 'agent.send performed', loss: 'host' },
  {
    point: 'before acknowledgement',
    boundary: 'quirky.workstreams sessions.send answered',
    loss: 'host'
  },
  { point: 'after the side effect', boundary: 'agent.send performed', loss: 'reply' },
  {
    point: 'before acknowledgement',
    boundary: 'quirky.workstreams sessions.send answered',
    loss: 'worker'
  }
]

it.each(SEND_EXITS)(
  'delivers a consumed answer once after losing the $loss $point',
  async ({ point, boundary, loss }) => {
    const host = await askedWorkstream()
    expect(answer(host, 'yes')).toMatchObject({ ok: true })
    host.advance(61_000)
    const lost = host.boundaries.arm(boundary, loss)
    const interrupted = host.runJob('workstreams').catch(() => null)
    await lost
    if (loss === 'host') {
      host.restart()
    }
    await interrupted
    expect(onlyDecision(host)).toMatchObject({ state: 'settled', answerOptionId: 'yes' })

    await runBackgroundWork(host)
    const counters = countWork(host, projectKey)
    expect(counters.promptsDelivered).toBe(1)
    expect(host.agents.sends[0]?.text).toContain('Choice: Yes')
    recordObservation({
      request: 'owner answer',
      owner,
      exit: point,
      lost: loss,
      outcome: 'answer kept, one prompt delivered',
      counters
    })
  }
)

// The two tests below hold known gaps still. A fix should change them, not work around them.

it('settles a Pipeline gate in Workstreams without moving the run', async () => {
  const host = await openHost()
  await createPipeline(host, projectKey)
  await startOneOffByHand(host, LOCAL_WORKTREE, 'start-1')
  await launchStageWorker(host, projectKey, 'stage-1')
  const runId = readRuns(host, projectKey)[0]?.runId
  await host.invoke(
    'pipelines',
    'tools.dispatch',
    { method: 'call', projectKey, name: 'stage_advance', input: { runId, stageId: 'work' } },
    caller
  )
  const [waiting] = readRuns(host, projectKey)
  expect(waiting?.stages.work?.status).toBe('waiting-on-you')

  expect(answer(host, 'approve')).toMatchObject({ ok: true })
  await runBackgroundWork(host)

  expect(onlyDecision(host)).toMatchObject({ state: 'settled', answerOptionId: 'approve' })
  expect(readRuns(host, projectKey)).toEqual([waiting])
  recordObservation({
    request: 'Pipeline gate answer',
    owner: LOCAL_WORKTREE.name,
    exit: 'none',
    lost: 'none',
    outcome: 'settled in Workstreams, run still waiting',
    counters: countWork(host, projectKey)
  })
})

it('holds a Workstream started from Issues as unconfirmed, with nothing created', async () => {
  const host = await openHost()
  await createPipeline(host, projectKey)
  const { offerId } = await offerIssueWork(host, projectKey, {
    action: 'new_workstream',
    base: 'main'
  })
  await approveIssueWork(host, offerId)
  await runIssuesJob(host)
  await runBackgroundWork(host)

  expect(await readIssueRun(host, projectKey)).toMatchObject({ step: 'reconciling' })
  const { value } = z
    .object({ value: z.object({ recent: z.array(z.object({ summary: z.string() })) }) })
    .parse(await host.invoke('issues', 'workflow.runs.list', { target: { project: projectKey } }))
  // The provider's request schema does not know the names Issues sends.
  expect(value.recent.map(({ summary }) => summary).join('\n')).toContain('worktreeName')
  expect(readWorkstreams(host, projectKey)).toEqual([])
  expect(countWork(host, projectKey)).toMatchObject({ launchRequests: 0, sessionsStarted: 0 })
})
