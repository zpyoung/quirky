import { HANDOFF_SCENARIO } from '@quirky/plugin-sdk/handoff-fixtures'
import { afterEach, describe, expect, it } from 'vitest'
import { stableFixtureId } from '../../plugins/pipelines/src/contracts/fake-workstreams-leases'
import { sha256Hex } from '../../plugins/pipelines/src/store/pipelines-db'
import {
  closeOneOffPipelineRuns,
  OneOffPipelineRun,
  projectKey,
  shellGate
} from './helpers/one-off-pipeline-run'

const REJECTION = 'Empty input still fails.'

afterEach(closeOneOffPipelineRuns)

const roles = (f: OneOffPipelineRun) => f.stage.sessions.map(({ role }) => role)

const launches = (f: OneOffPipelineRun) =>
  f.runs.replay.ledger.records(projectKey, f.runId).filter((record) => record.record === 'launch')

/** The host says no once, and the next start goes through. */
function refuseNextStart(f: OneOffPipelineRun, meanwhile: () => Promise<unknown> = async () => {}) {
  const { startWorker } = f.scope
  f.scope.startWorker = async (_, { operationId }) => {
    f.scope.startWorker = startWorker
    await meanwhile()
    return { status: 'refused', operationId, code: 'peer_unreachable', reason: 'offline' }
  }
}

describe('a start whose reply was lost on a stage with a handoff', () => {
  it.each(['withdrawn', 'unreadable'] as const)(
    'is repeated although an input it was given is now %s',
    async (problem) => {
      const f = new OneOffPipelineRun()
      const [required] = HANDOFF_SCENARIO.resources
      if (!required) {
        throw new Error('The scenario has a required input')
      }
      f.sources.readResource = async () => required.found
      await f.start({
        handoff: { policy: 'clean', resources: [required.ref] },
        gate: { ...shellGate, attempts: 5 }
      })
      f.output = 'one failure'
      await f.handOver(0)
      await f.tickWithLostReply()
      f.sources.readResource = async () =>
        problem === 'withdrawn' ? { ...required.found, grant: 'withdrawn' } : null
      await f.tick()
      expect(f.starts[2]).toEqual(f.starts[1])
      expect(f.pendingDecision).toBeUndefined()
      expect(f.stage.sessions).toHaveLength(2)
      f.output = ''
      expect((await f.handOver(1)).outcome).toBe('passed')
    }
  )

  it('is repeated for the agent it asked for although the tier settings changed', async () => {
    const f = new OneOffPipelineRun()
    f.library.setTierOverrides(projectKey, { strong: [{ agent: 'claude', model: 'one' }] })
    await f.start({
      handoff: { policy: 'clean' },
      cast: { primary: { kind: 'rule', rule: 'strong-tier' }, fallbacks: [] },
      gate: { ...shellGate, attempts: 5 }
    })
    f.output = 'one failure'
    await f.handOver(0)
    await f.tickWithLostReply()
    f.library.setTierOverrides(projectKey, { strong: [{ agent: 'claude', model: 'two' }] })
    await f.tick()
    expect(f.starts[1]?.model).toBe('one')
    expect(f.starts[2]).toEqual(f.starts[1])
    await f.handOver(1)
    await f.tick()
    expect(f.starts[3]?.model).toBe('two')
  })

  it.each(['both sides', 'the reviewer alone'] as const)(
    'gets an answer that came meanwhile only in the start after it, with a handoff on %s',
    async (placement) => {
      const f = new OneOffPipelineRun()
      const handoff = { policy: 'clean' } as const
      await f.start({
        gate: { kind: 'approval' },
        rounds: {
          mode: 'check-then-fix',
          max: 9,
          check: { prompt: 'Review it.', handoff },
          fix: placement === 'both sides' ? { handoff } : {}
        }
      })
      await f.handOver(0)
      f.workstreams.faults.failNextStartWorkerWithTimeout = true
      await f.answer('send-back', 'Rename the flag')
      expect(f.stage.sessions).toHaveLength(1)
      expect((await f.handOver(1)).outcome).toBe('needs-approval')
      await f.answer('send-back', 'Add a test')
      expect(f.starts[2]).toEqual(f.starts[1])
      await f.tick()
      await f.tick()
      expect(roles(f)).toEqual(['check', 'fix', 'fix'])
      expect(f.starts).toHaveLength(4)
      expect(f.starts[3]?.prompt).toContain('Add a test')
      expect(f.starts[3]?.prompt).not.toContain('Rename the flag')
    }
  )

  it('replaces a reviewer that handed over without a verdict before its start was confirmed', async () => {
    const f = new OneOffPipelineRun()
    await f.start({ gate: { kind: 'reviewer' }, handoff: { policy: 'clean' } })
    await f.handOver(0)
    await f.tickWithLostReply()
    await f.handOver(1)
    expect(f.stage.attempts).toBe(1)
    await f.tick()
    await f.tick()
    expect(roles(f)).toEqual(['work', 'check', 'check'])
  })

  it.each(['check', 'fix'] as const)(
    "replaces the stage's first reviewer in the same way, with a handoff on %s",
    async (side) => {
      const f = new OneOffPipelineRun()
      const handoff = { policy: 'clean' } as const
      f.workstreams.faults.failNextStartWorkerWithTimeout = true
      await f.start({
        gate: { kind: 'reviewer' },
        rounds: {
          mode: 'check-then-fix',
          max: 9,
          check: { prompt: 'Review it.', ...(side === 'check' ? { handoff } : {}) },
          fix: side === 'fix' ? { handoff } : {}
        }
      })
      await f.handOver(0)
      await f.tick()
      await f.tick()
      expect(roles(f)).toEqual(['check', 'check'])
    }
  )

  it('stays saved when the repeat is refused, and keeps one record of its attempt', async () => {
    const f = new OneOffPipelineRun()
    await f.start({ gate: { kind: 'reviewer' }, handoff: { policy: 'evidence-only' } })
    await f.handOver(0)
    await f.tickWithLostReply()
    await f.reject(1, REJECTION)
    await f.handOver(1)
    refuseNextStart(f)
    await f.tick()
    expect(f.stage.startingHandoff).toHaveProperty('unanswered')
    await f.tick()
    expect(f.starts[2]).toEqual(f.starts[1])
    const reviewer = f.attempts.find(({ role }) => role === 'check')
    expect(f.attempts).toHaveLength(2)
    expect(reviewer?.attempt).toBe(1)
    expect(launches(f).slice(1)).toMatchObject([
      { outcome: 'started', attempt: 1, attemptKey: reviewer?.key }
    ])
  })

  it('keeps one record of its attempt when the first try was refused', async () => {
    const f = new OneOffPipelineRun()
    await f.start({ handoff: { policy: 'clean' }, gate: { ...shellGate, attempts: 5 } })
    f.output = 'one failure'
    await f.handOver(0)
    refuseNextStart(f)
    await f.tick()
    await f.tickWithLostReply()
    f.commit += 1
    await f.handOver(1)
    await f.tick()
    expect(f.stage.sessions).toHaveLength(2)
    expect(launches(f).map(({ outcome, attempt }) => [outcome, attempt])).toEqual([
      ['started', 1],
      ['refused', 2],
      ['started', 2]
    ])
    expect(f.attempts.map(({ attempt }) => attempt)).toEqual([1, 2, 2])
    expect(launches(f).at(-1)?.attemptKey).toBe(f.attempts.at(-1)?.key)
  })

  it('counts as one relaunch when it replaced a lost agent', async () => {
    const f = new OneOffPipelineRun()
    await f.start({ handoff: { policy: 'clean' } })
    const lost = f.stage.sessions[0]?.sessionId
    f.loseSession()
    await f.tickWithLostReply()
    expect(f.stage.relaunches).toBe(0)
    await f.tick()
    expect(f.stage.relaunches).toBe(1)
    expect(f.stage.sessions.at(-1)?.relaunchOf).toBe(lost)
  })

  it('is replaced when its agent ended before the start was confirmed', async () => {
    const f = new OneOffPipelineRun()
    await f.start({ gate: { ...shellGate, attempts: 5 }, handoff: { policy: 'clean' } })
    f.output = 'one failure'
    await f.handOver(0)
    await f.tickWithLostReply()
    const operation = `${f.run.scopeId}:${f.starts[1]?.operationId}`
    const unheardOf = stableFixtureId('sess', operation)
    f.loseSession('', unheardOf)
    await f.tick()
    expect(f.stage.sessions.at(-1)).toMatchObject({ sessionId: unheardOf, outcome: 'crashed' })
    await f.tick()
    expect(f.stage.sessions.at(-1)).toMatchObject({ relaunchOf: unheardOf, endedAt: null })
    expect(f.starts).toHaveLength(4)
    await f.tick()
    expect(f.starts).toHaveLength(4)
  })
})

it('keeps the round of a refused start when work was judged in it meanwhile', async () => {
  const f = new OneOffPipelineRun()
  await f.start({ gate: { kind: 'reviewer' }, handoff: { policy: 'evidence-only' } })
  await f.handOver(0)
  await f.tick()
  await f.reject(1, REJECTION)
  await f.handOver(1)
  refuseNextStart(f, () => f.reject(null, REJECTION))
  await f.tick()
  expect(f.stage.verdicts.map(({ round }) => round)).toEqual([0, 1])
  expect(f.stage.round).toBe(1)
})

it.each([{ handoff: { policy: 'clean' } }, {}] as const)(
  'records a launch with the round of its attempt on a stage without rounds, with %o',
  async (stage) => {
    const f = new OneOffPipelineRun()
    await f.start({ gate: { kind: 'reviewer' }, ...stage })
    await f.handOver(0)
    await f.tick()
    await f.reject(1, REJECTION)
    await f.handOver(1)
    await f.tick()
    expect(f.attempts.map(({ round }) => round)).toEqual([0, 0, 1])
    expect(launches(f).map(({ round }) => round)).toEqual([0, 0, 1])
  }
)

it('asks for a reviewer under another ID than a version that told it no report ID', async () => {
  const f = new OneOffPipelineRun()
  await f.start({ gate: { kind: 'reviewer' } })
  await f.handOver(0)
  await f.tick()
  const earlier = (role: string) =>
    `stage_${sha256Hex(`${f.runId}:build:0:0:${role}`).slice(0, 24)}`
  expect(f.starts[0]?.operationId).toBe(earlier('work'))
  expect(f.starts[1]?.role).toBe('check')
  expect(f.starts[1]?.operationId).not.toBe(earlier('check'))
})
