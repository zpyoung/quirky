import { asSavedData } from '@quirky/plugin-sdk/handoff'
import { describe, expect, it } from 'vitest'
import { PipelinesDb } from '../../../plugins/pipelines/src/store/pipelines-db'
import { saveExactCopy } from './exact-copy'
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
const COPIED = 'Keep the limit at 40.\nAsk before raising it.'

/** Two owner-approved stages with a handoff. */
async function saveStages(host: PluginRecoveryHost, handoff: object): Promise<void> {
  await createPipeline(host, projectKey)
  const stage = (id: string) => ({
    id,
    name: id,
    prompt: `Do the ${id}.`,
    gate: { kind: 'approval' },
    handoff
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
}

/** The first stage's agent starts, but its reply is lost. */
async function startUnrecorded(boundary: string): Promise<PluginRecoveryHost> {
  const host = await openHost()
  await saveStages(host, { policy: 'evidence-only' })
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

describe('a start with an exact copy that was saved right before the host exited', () => {
  async function exitBeforeLaunch() {
    const host = await openHost()
    const copy = await saveExactCopy(host, LOCAL_WORKTREE, COPIED)
    const resources = [{ ...copy.ref, required: false }]
    await saveStages(host, { policy: 'clean', resources })
    const exited = host.boundaries.arm(
      'quirky.pipelines requests.send scope.startWorker requested',
      'host'
    )
    void startOneOff(host, LOCAL_WORKTREE, 'start-1').catch(() => undefined)
    await exited
    host.restart()
    expect(keepsText(host)).toBe(true)
    return { host, copy }
  }

  const prompts = (host: PluginRecoveryHost) => host.agents.started.map(({ prompt }) => prompt)
  const cards = (host: PluginRecoveryHost) =>
    onlyRun(host, projectKey).stages.plan?.decisions.map(({ kind, state, degradedReasons }) => ({
      kind,
      state,
      degradedReasons
    }))
  const CARD = { kind: 'handoff-paused', degradedReasons: ['start_not_confirmed'] }

  function keepsText(host: PluginRecoveryHost): boolean {
    const { db } = new PipelinesDb(host.dataDirectory('pipelines'))
    try {
      const rows = db.prepare('SELECT payload_json, result_json FROM effect_receipts').all()
      return JSON.stringify(rows).includes('Keep the limit at 40.')
    } finally {
      db.close()
    }
  }

  it('is sent again, once, while the copy is still allowed', async () => {
    const { host } = await exitBeforeLaunch()
    await pass(host, 2)
    expect(prompts(host)).toEqual([expect.stringContaining(asSavedData(COPIED))])
    expect(cards(host)).toEqual([])
    expect(keepsText(host)).toBe(false)
  })

  it('reaches no agent once the copy is deleted, and asks before another one starts', async () => {
    const { host, copy } = await exitBeforeLaunch()
    expect(await copy.remove()).toMatchObject({ ok: true })
    await pass(host, 2)
    expect(prompts(host)).toEqual([])
    expect(cards(host)).toEqual([{ ...CARD, state: 'pending' }])
    expect(keepsText(host)).toBe(false)

    await answerOnlyDecision(host, projectKey, 'try-again')
    await pass(host)
    expect(prompts(host)).toEqual([expect.not.stringContaining('Keep the limit at 40.')])
    expect(onlyRun(host, projectKey).stages.plan?.sessions).toHaveLength(1)
  })

  it('waits for Project Resources, then asks, and keeps what it was given until then', async () => {
    const { host } = await exitBeforeLaunch()
    const restore = host.disable('project-resources')
    await pass(host, 3)
    expect(cards(host)).toEqual([])
    await pass(host)
    expect(cards(host)).toEqual([{ ...CARD, state: 'pending' }])
    expect(prompts(host)).toEqual([])
    expect(keepsText(host)).toBe(true)

    restore()
    await answerOnlyDecision(host, projectKey, 'try-again')
    await pass(host)
    expect(open(host)).toEqual([false, true])
    expect(keepsText(host)).toBe(false)
  })
})
