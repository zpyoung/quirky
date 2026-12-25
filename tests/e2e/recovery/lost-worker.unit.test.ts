import { join } from 'node:path'
import { expect, it } from 'vitest'
import { z } from 'zod'
import { scopeEventSchema } from '../../../plugins/pipelines/src/contracts/workstreams-scope-v1'
import { WorkstreamsDb } from '../../../plugins/workstreams/src/store/workstreams-db'
import { recoveryHosts, type PluginRecoveryHost } from './plugin-recovery-host'
import {
  createPipeline,
  LOCAL_FOLDER,
  LOCAL_WORKTREE,
  PIPELINE,
  startOneOff,
  WORK_TARGETS,
  type WorkTarget
} from './plugin-work-routes'
import { recordObservation } from './recovery-observation'
import { countWork, readRuns } from './work-counters'

const openHost = recoveryHosts()
const INSPECT = 'quirky.workstreams sessions.inspect requested'
const advanced = z.object({
  ok: z.literal(true),
  value: z.looseObject({ outcome: z.string() })
})

/** One stage that waits for the owner, so only a lost agent can make Pipelines start another. */
async function startRun(
  host: PluginRecoveryHost,
  target: WorkTarget,
  stage: { handoff?: { policy: 'handoff' }; relaunches?: number }
): Promise<void> {
  const { projectKey } = target
  await createPipeline(host, projectKey)
  const { relaunches = 2, ...options } = stage
  await host.invoke('pipelines', 'panel.action', {
    projectKey,
    action: 'definition.saveDefinition',
    payload: {
      expectedRevision: 1,
      definition: {
        id: PIPELINE,
        name: 'Recovery check',
        stages: [
          {
            id: 'build',
            name: 'Build',
            prompt: 'Fix it.',
            gate: { kind: 'approval' },
            limits: {
              softMinutes: 30,
              hardMinutes: 60,
              idleMinutes: 10,
              noProgressMinutes: 20,
              relaunches
            },
            ...options
          }
        ]
      }
    }
  })
  expect(await startOneOff(host, target, 'start-1')).toMatchObject({ status: 'started' })
}

/** One minute of background work: Workstreams checks its workers, then Pipelines reads the log. */
async function pass(host: PluginRecoveryHost, times = 1): Promise<void> {
  for (let done = 0; done < times; done += 1) {
    host.advance(61_000)
    expect(await host.runJob('workstreams')).toBe(true)
    expect(await host.runJob('pipelines')).toBe(true)
  }
}

function show(host: PluginRecoveryHost, sessionId: string | undefined, open: boolean): void {
  const chat = host.agents.sessions.get(sessionId ?? '')
  if (!chat) {
    throw new Error(`No session ${sessionId}`)
  }
  chat.open = open
}

function onlyRun(host: PluginRecoveryHost, projectKey: string) {
  const [run, extra] = readRuns(host, projectKey)
  const stage = run?.stages.build
  if (!run || !stage || extra) {
    throw new Error('Expected one run')
  }
  return { run, stage }
}

function endings(host: PluginRecoveryHost, projectKey: string) {
  const db = new WorkstreamsDb(join(host.dataDirectory('workstreams'), 'workstreams.db'))
  try {
    return db
      .listScopeEvents(projectKey, { limit: 100 })
      .events.map((event) => scopeEventSchema.parse(event))
      .filter((event) => event.kind === 'scope.worker.ended')
  } finally {
    db.close()
  }
}

const inspections = (host: PluginRecoveryHost) =>
  host.boundaries.trace.filter((boundary) => boundary === INSPECT).length

it.each(WORK_TARGETS)(
  'replaces a dead stage agent once in a $name, and refuses what the dead one reports later',
  async (target) => {
    const host = await openHost()
    const { projectKey, caller } = target
    await startRun(host, target, { handoff: { policy: 'handoff' } })
    const dead = onlyRun(host, projectKey).stage.sessions[0]
    show(host, dead?.sessionId, false)
    await pass(host)
    expect(endings(host, projectKey)).toEqual([])
    expect(host.agents.launchRequests).toBe(1)

    host.restart()
    await pass(host)
    host.restart()
    await pass(host, 3)
    expect(endings(host, projectKey)).toEqual([
      expect.objectContaining({ sessionId: dead?.sessionId, outcome: 'crashed' })
    ])
    const { run, stage } = onlyRun(host, projectKey)
    expect(stage.sessions).toMatchObject([
      { endedAt: expect.any(String), outcome: 'crashed' },
      {
        relaunchOf: dead?.sessionId,
        endedAt: null,
        handoff: { id: expect.stringMatching(/^att_/) }
      }
    ])
    expect(stage.relaunches).toBe(1)
    expect(host.agents.started).toHaveLength(2)
    expect(host.agents.started[1]?.prompt).toContain('Check recovery')
    expect(host.agents.started[1]?.prompt).toContain(stage.sessions[1]?.handoff?.id)

    const handOver = async (session = dead) => {
      const { launchOperationId: launch, handoff } = session ?? {}
      const input = { runId: run.runId, stageId: 'build', launch, handoffId: handoff?.id }
      const reply = await host.invoke(
        'pipelines',
        'tools.dispatch',
        { method: 'call', projectKey, name: 'stage_advance', input },
        caller
      )
      return advanced.parse(reply).value.outcome
    }
    expect(await handOver()).toBe('stale-discarded')
    expect(await handOver(stage.sessions[1])).toBe('needs-approval')
    recordObservation({
      request: 'one-off stage agent',
      owner: target.name,
      exit: 'agent gone',
      lost: 'none',
      outcome: 'one replacement, late result refused',
      counters: countWork(host, projectKey)
    })
  }
)

it('leaves an agent alone when a live answer follows each reading of it as ended', async () => {
  const host = await openHost()
  const { projectKey } = LOCAL_FOLDER
  await startRun(host, LOCAL_FOLDER, { handoff: { policy: 'handoff' } })
  const sessionId = onlyRun(host, projectKey).stage.sessions[0]?.sessionId
  for (const open of [false, true, false, true]) {
    show(host, sessionId, open)
    await pass(host)
  }
  expect(endings(host, projectKey)).toEqual([])
  expect(onlyRun(host, projectKey).stage.sessions).toHaveLength(1)
  expect(host.agents.launchRequests).toBe(1)
})

it('asks the owner once the relaunches are used up, and then checks no worker', async () => {
  const host = await openHost()
  const { projectKey } = LOCAL_FOLDER
  await startRun(host, LOCAL_FOLDER, { handoff: { policy: 'handoff' }, relaunches: 1 })
  const loseAgent = async () => {
    show(host, onlyRun(host, projectKey).stage.sessions.at(-1)?.sessionId, false)
    await pass(host, 2)
  }
  await loseAgent()
  expect(host.agents.launchRequests).toBe(2)
  await loseAgent()
  expect(onlyRun(host, projectKey).stage.decisions).toMatchObject([
    { kind: 'relaunches-exhausted', state: 'pending' }
  ])
  const asked = inspections(host)
  await pass(host, 3)
  expect(inspections(host)).toBe(asked)
  expect(endings(host, projectKey)).toHaveLength(2)
  expect(host.agents.launchRequests).toBe(2)
})

it('records a dead agent on a stage without a handoff, and changes nothing about its run', async () => {
  const host = await openHost()
  const { projectKey } = LOCAL_WORKTREE
  await startRun(host, LOCAL_WORKTREE, {})
  const before = onlyRun(host, projectKey)
  show(host, before.stage.sessions[0]?.sessionId, false)
  await pass(host, 3)
  expect(endings(host, projectKey)).toHaveLength(1)
  expect(onlyRun(host, projectKey)).toEqual(before)
  expect(host.agents.launchRequests).toBe(1)
})

it('replaces nothing for a run that was stopped', async () => {
  const host = await openHost()
  const { projectKey } = LOCAL_FOLDER
  await startRun(host, LOCAL_FOLDER, { handoff: { policy: 'handoff' } })
  const { run, stage } = onlyRun(host, projectKey)
  show(host, stage.sessions[0]?.sessionId, false)
  await pass(host)
  await host.invoke('pipelines', 'panel.action', {
    projectKey,
    action: 'oneOff.stop',
    payload: { runId: run.runId }
  })
  await pass(host, 3)
  expect(endings(host, projectKey)).toEqual([])
  expect(onlyRun(host, projectKey).run.status).toBe('stopped')
  expect(host.agents.launchRequests).toBe(1)
})

it('never reports an agent it asked to stop, although the host did not confirm the stop', async () => {
  const host = await openHost()
  const { projectKey } = LOCAL_FOLDER
  await startRun(host, LOCAL_FOLDER, { handoff: { policy: 'handoff' } })
  const { run, stage } = onlyRun(host, projectKey)
  host.intercepts.set('quirky.workstreams sessions.stop', () => {
    throw new Error('peer_offline')
  })
  await host.invoke('pipelines', 'panel.action', {
    projectKey,
    action: 'oneOff.stop',
    payload: { runId: run.runId }
  })
  show(host, stage.sessions[0]?.sessionId, false)
  await pass(host, 3)
  expect(endings(host, projectKey)).toEqual([])
  expect(host.agents.launchRequests).toBe(1)
})
