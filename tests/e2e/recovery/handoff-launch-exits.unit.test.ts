import { expect, it } from 'vitest'
import { recoveryHosts, type PluginRecoveryHost } from './plugin-recovery-host'
import {
  answerOnlyDecision,
  createPipeline,
  LOCAL_WORKTREE,
  onlyRun,
  onlyWorkstream,
  PIPELINE,
  startOneOff
} from './plugin-work-routes'
import { recordObservation } from './recovery-observation'
import { countWork } from './work-counters'

const openHost = recoveryHosts()
const { projectKey, caller } = LOCAL_WORKTREE

/** Two owner-approved stages with a handoff. The first one's agent starts, but its reply is lost. */
async function startUnrecorded(boundary: string): Promise<PluginRecoveryHost> {
  const host = await openHost()
  await createPipeline(host, projectKey)
  const stage = (id: string) => ({
    id,
    name: id,
    prompt: `Do the ${id}.`,
    gate: { kind: 'approval' },
    handoff: { policy: 'evidence-only' }
  })
  await host.invoke('pipelines', 'panel.action', {
    projectKey,
    action: 'definition.saveDefinition',
    payload: {
      expectedRevision: 1,
      definition: {
        id: PIPELINE,
        name: 'Recovery check',
        stages: [stage('plan'), stage('build')]
      }
    }
  })
  const lost = host.boundaries.arm(boundary, 'reply')
  expect(await startOneOff(host, LOCAL_WORKTREE, 'start-1')).toMatchObject({
    status: 'unconfirmed'
  })
  await lost
  expect(onlyWorkstream(host, projectKey).sessions).toEqual([])
  expect(open(host)).toEqual([true])
  return host
}

const open = (host: PluginRecoveryHost) =>
  [...host.agents.sessions.values()].map((session) => session.open)

async function pass(host: PluginRecoveryHost, times = 1): Promise<void> {
  for (let done = 0; done < times; done += 1) {
    host.advance(61_000)
    expect(await host.runJob('workstreams')).toBe(true)
    expect(await host.runJob('pipelines')).toBe(true)
  }
}

/** What the newest agent sends, with the IDs its own instructions gave it. */
function handOver(host: PluginRecoveryHost, agent = host.agents.started.length - 1) {
  const named = (id: string) =>
    new RegExp(`"${id}":"([^"]+)"`).exec(host.agents.started[agent]?.prompt ?? '')?.[1]
  const { runId, currentStageId } = onlyRun(host, projectKey)
  const input = {
    runId,
    stageId: currentStageId,
    launch: named('launch'),
    handoffId: named('handoffId')
  }
  return host.invoke(
    'pipelines',
    'tools.dispatch',
    { method: 'call', projectKey, name: 'stage_advance', input },
    caller
  )
}

function stop(host: PluginRecoveryHost): Promise<unknown> {
  return host.invoke('pipelines', 'panel.action', {
    projectKey,
    action: 'oneOff.stop',
    payload: { runId: onlyRun(host, projectKey).runId }
  })
}

it('stops an agent whose report confirmed its start before the next one starts', async () => {
  const host = await startUnrecorded('quirky.workstreams sessions.launch answered')
  expect(await handOver(host)).toMatchObject({ value: { outcome: 'needs-approval' } })
  expect(onlyWorkstream(host, projectKey).sessions).toHaveLength(1)
  await answerOnlyDecision(host, projectKey, 'approve')
  await pass(host)
  expect(onlyRun(host, projectKey).currentStageId).toBe('build')
  expect(open(host)).toEqual([false, true])
  await stop(host)
  expect(open(host)).toEqual([false, false])
  recordObservation({
    request: 'one-off stage agent',
    owner: LOCAL_WORKTREE.name,
    exit: 'before the session is recorded',
    lost: 'reply',
    outcome: 'confirmed by its own hand-over, then stopped',
    counters: countWork(host, projectKey)
  })
})

it('moves no stage on for an agent it cannot confirm', async () => {
  const host = await startUnrecorded('agent.launchReplay performed')
  await expect(handOver(host)).rejects.toThrow('stage_worker_unconfirmed')
  expect(onlyRun(host, projectKey)).toMatchObject({
    currentStageId: 'plan',
    stages: { plan: { status: 'open', sessions: [] } }
  })
  host.agents.deliverLaunchEvidence()
  expect(await handOver(host)).toMatchObject({ value: { outcome: 'needs-approval' } })
  expect(host.agents.sessions.size).toBe(1)
})

it.each([
  { option: 'try-again', stageId: 'plan' },
  { option: 'skip', stageId: 'build' }
])(
  'stops the agent of a start the owner gave up with $option before another starts',
  async ({ option, stageId }) => {
    const host = await startUnrecorded('agent.launchReplay performed')
    await pass(host, 4)
    expect(onlyRun(host, projectKey).stages.plan?.decisions).toMatchObject([
      { kind: 'handoff-paused', degradedReasons: ['start_not_confirmed'], state: 'pending' }
    ])
    host.agents.deliverLaunchEvidence()
    await answerOnlyDecision(host, projectKey, option)
    await pass(host)
    expect(open(host)).toEqual([false, true])
    expect(onlyRun(host, projectKey).stages[stageId]?.sessions).toMatchObject([
      { sessionId: [...host.agents.sessions.keys()][1] }
    ])
    expect(await handOver(host, 0)).toMatchObject({ value: { outcome: 'stale-discarded' } })
    await stop(host)
    expect(open(host)).toEqual([false, false])
  }
)
