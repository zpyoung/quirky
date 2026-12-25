import { afterEach, describe, expect, it } from 'vitest'
import {
  closeOneOffPipelineRuns,
  OneOffPipelineRun,
  shellGate
} from './helpers/one-off-pipeline-run'

const NOTE = 'Rename the flag'
const REVIEWED = { gate: { kind: 'reviewer' } } as const

afterEach(closeOneOffPipelineRuns)

const roles = (f: OneOffPipelineRun) => f.starts.map(({ role }) => role)

async function ticks(f: OneOffPipelineRun, count = 3): Promise<void> {
  for (let tick = 0; tick < count; tick += 1) {
    await f.tick()
  }
}

describe('what the owner answers a stage with a handoff', () => {
  it('starts one fixer for a send-back when only the reviewer has a handoff', async () => {
    const f = new OneOffPipelineRun()
    await f.start({
      ...REVIEWED,
      handoffApproval: true,
      rounds: {
        mode: 'check-then-fix',
        max: 5,
        check: { prompt: 'Review it.', handoff: { policy: 'clean' } },
        fix: {}
      }
    })
    await f.review(0, 'pass')
    expect((await f.handOver(0)).outcome).toBe('needs-approval')
    await f.answer('send-back', NOTE)
    await ticks(f)
    expect(roles(f)).toEqual(['check', 'fix'])
    expect(f.starts[1]?.prompt).toContain(NOTE)
    await f.handOver(1)
    await ticks(f)
    expect(roles(f)).toEqual(['check', 'fix', 'check'])
  })

  it('starts one agent with what the owner wrote on an approval card without choosing', async () => {
    const f = new OneOffPipelineRun()
    await f.start({ handoff: { policy: 'evidence-only' }, gate: { kind: 'approval' } })
    await f.handOver(0)
    await f.answer(null, NOTE)
    await ticks(f)
    expect(roles(f)).toEqual(['work', 'work'])
    expect(f.starts[1]?.prompt).toContain(NOTE)
  })

  it('starts one fixer with what the owner wrote on a round card without choosing', async () => {
    const f = new OneOffPipelineRun()
    await f.start({
      ...REVIEWED,
      handoff: { policy: 'evidence-only' },
      rounds: { mode: 'check-then-fix', max: 1, check: { prompt: 'Review it.' }, fix: {} }
    })
    await f.reject(0, 'Empty input still fails.')
    await f.answer(null, NOTE)
    await ticks(f)
    expect(roles(f)).toEqual(['check', 'fix'])
    expect(f.starts[1]?.prompt).toContain(NOTE)
  })

  it.each([{ handoff: { policy: 'evidence-only' } }, {}] as const)(
    'allows one more attempt for what the owner wrote on an attempts card, with %o',
    async (stage) => {
      const f = new OneOffPipelineRun()
      await f.start(stage)
      f.output = 'one failure'
      await f.handOver(0)
      await f.answer(null, NOTE)
      await ticks(f)
      expect(roles(f)).toEqual(['work', 'work'])
      expect(f.starts[1]?.prompt).toContain(NOTE)
      expect(f.pendingDecision).toBeUndefined()
      expect((await f.handOver(1)).outcome).toBe('failed')
      expect(f.pendingDecision?.kind).toBe('attempts-exhausted')
      expect(f.stage.extraAttempts).toBe('handoff' in stage ? 1 : 0)
    }
  )

  it('relaunches a lost agent once more for what the owner wrote on a relaunch card', async () => {
    const f = new OneOffPipelineRun()
    await f.start({ handoff: { policy: 'clean' } })
    for (let lost = 0; lost < 3; lost += 1) {
      f.loseSession()
      await f.tick()
    }
    expect(f.pendingDecision?.kind).toBe('relaunches-exhausted')
    await f.answer(null, NOTE)
    await ticks(f)
    expect(f.starts).toHaveLength(4)
    expect(f.starts[3]?.prompt).toContain(NOTE)
    expect(f.pendingDecision).toBeUndefined()
  })

  it.each(['continue', 'adaptive'] as const)(
    'starts a new agent when the owner says to keep trying under %s, since nothing tells the open one',
    async (policy) => {
      const f = new OneOffPipelineRun()
      await f.start({ handoff: { policy } })
      f.output = 'one failure'
      await f.handOver(0)
      await f.answer('keep-trying')
      await ticks(f)
      expect(f.starts).toHaveLength(2)
      expect(f.stage.keptSession).toBeUndefined()
    }
  )

  it('starts a new reviewer when the owner says to keep trying after one gave no verdict', async () => {
    const f = new OneOffPipelineRun()
    await f.start({ ...REVIEWED, handoff: { policy: 'continue' } })
    await f.handOver(0)
    await f.tick()
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await f.handOver(1)
    }
    expect(f.pendingDecision?.kind).toBe('attempts-exhausted')
    await f.answer('keep-trying')
    await ticks(f)
    expect(roles(f)).toEqual(['work', 'check', 'check'])
  })

  it.each([NOTE, null])('starts one agent for Retry check answered with %s', async (text) => {
    const f = new OneOffPipelineRun()
    await f.start({ handoff: { policy: 'evidence-only' }, gate: { ...shellGate, attempts: 5 } })
    f.checkTimesOut = true
    for (let check = 0; check < 3; check += 1) {
      await f.handOver(0)
    }
    expect(f.pendingDecision?.kind).toBe('check-errors')
    await f.answer('retry', text)
    await ticks(f)
    expect(f.starts).toHaveLength(2)
    expect(f.starts[1]?.prompt).toContain(text ?? 'Fix it.')
    expect(f.stage.sessions[1]?.relaunchOf).toBeNull()
  })

  it.each(['handoff', 'evidence-only', 'clean'] as const)(
    'gives an answer again when the agent that got it under %s was lost, but not once it was handed over',
    async (policy) => {
      const f = new OneOffPipelineRun()
      await f.start({ handoff: { policy }, gate: { kind: 'approval' } })
      await f.handOver(0)
      await f.answer('send-back', NOTE)
      f.loseSession()
      await ticks(f)
      expect(f.starts).toHaveLength(3)
      expect(f.starts[2]?.prompt).toContain(NOTE)
      expect(f.stage.relaunches).toBe(1)

      await f.handOver(2)
      f.loseSession()
      await f.answer('send-back', 'Add a test')
      await ticks(f)
      expect(f.starts).toHaveLength(4)
      expect(f.starts[3]?.prompt).toContain('Add a test')
      expect(f.starts[3]?.prompt).not.toContain(NOTE)
      expect(f.stage.relaunches).toBe(1)
    }
  )

  it.each(['both', 'check', 'fix'] as const)(
    'starts the fixer for an answer to a failed fix, with a handoff on %s',
    async (placement) => {
      for (const card of ['keep-trying', 'retry'] as const) {
        const f = new OneOffPipelineRun()
        const on = (side: string) =>
          placement === 'both' || placement === side
            ? { handoff: { policy: 'evidence-only' } as const }
            : {}
        await f.start({
          gate: { ...shellGate, attempts: 2 },
          rounds: {
            mode: 'check-then-fix',
            max: 9,
            check: { prompt: 'Review it.', ...on('check') },
            fix: { prompt: 'Fix it.', ...on('fix') }
          }
        })
        f.output = 'one failure'
        await f.handOver(0)
        await f.tick()
        f.checkTimesOut = card === 'retry'
        while (!f.pendingDecision) {
          await f.handOver(1)
        }
        await f.answer(card, NOTE)
        await ticks(f)
        expect(roles(f)).toEqual(['check', 'fix', 'fix'])
        expect(f.starts[2]?.prompt).toContain(NOTE)
      }
    }
  )

  it.each(['missing-skill', 'relaunches-exhausted'] as const)(
    'tells a fixer without a handoff every answer it was not given yet, after a %s card',
    async (card) => {
      const f = new OneOffPipelineRun()
      await f.start({
        gate: { kind: 'approval' },
        rounds: {
          mode: 'check-then-fix',
          max: 9,
          check: { prompt: 'Review it.', handoff: { policy: 'clean' } },
          fix: card === 'missing-skill' ? { skill: 'parser' } : {}
        }
      })
      await f.handOver(0)
      await f.answer('send-back', NOTE)
      while (!f.pendingDecision) {
        f.loseSession()
        await f.tick()
      }
      expect(f.pendingDecision.kind).toBe(card)
      await f.answer(card === 'missing-skill' ? 'prompt-only' : 'allow-more', 'Use node 20')
      expect(f.starts.at(-1)?.role).toBe('fix')
      expect(f.starts.at(-1)?.prompt).toContain(NOTE)
      expect(f.starts.at(-1)?.prompt).toContain('Use node 20')

      await f.handOver(f.starts.length - 1)
      await f.answer('send-back', 'Add a test')
      expect(f.starts.at(-1)?.prompt).toContain('Add a test')
      expect(f.starts.at(-1)?.prompt).not.toContain(NOTE)
    }
  )

  it.each(['fail', 'pass'] as const)(
    'gives an answer to the next reviewer only if the one that ended had not rejected the work: %s',
    async (status) => {
      const f = new OneOffPipelineRun()
      await f.start({ ...REVIEWED, handoff: { policy: 'clean' }, handoffApproval: true })
      await f.handOver(0)
      await f.tick()
      await f.review(1, 'pass')
      await f.handOver(1)
      await f.answer('send-back', NOTE)
      await f.handOver(2)
      await f.tick()
      expect(f.starts[3]).toMatchObject({ role: 'check', prompt: expect.stringContaining(NOTE) })
      await f.review(3, status, 'Empty input still fails.')
      f.loseSession()
      await f.tick()
      if (status === 'fail') {
        await f.handOver(4)
        await f.tick()
      }
      const next = f.starts.at(-1)
      expect(next?.role).toBe('check')
      expect(next?.prompt.includes(NOTE)).toBe(status === 'pass')
    }
  )
})

const lockedTest = (f: OneOffPipelineRun) => ({
  memberKey: f.starts[0]?.memberKey ?? '',
  hostId: 'local',
  command: 'node locked-parser.js',
  testFilePath: 'locked-parser.js',
  commitOid: '1'.padStart(40, 'a'),
  contentsSha256: 'a'.repeat(64),
  contents: 'process.exit(1)'
})

describe('a test that an earlier stage locked', () => {
  it.each(['handoff', 'evidence-only', 'clean'] as const)(
    'is told once to every agent under %s, and its record says so',
    async (policy) => {
      const f = new OneOffPipelineRun()
      await f.start({
        handoff: { policy },
        gate: { kind: 'evidence', check: 'fails-at-base-passes-now', attempts: 5 }
      })
      const { run } = f
      const locked = lockedTest(f)
      if (run.stages.build) {
        run.stages.build.lockedTest = locked
      }
      f.runs.commitRun(run)
      await f.handOver(0)
      await f.tick()
      const prompt = f.starts[1]?.prompt ?? ''
      expect(prompt.split(locked.command)).toHaveLength(2)
      expect(prompt).toContain('leave the file as it is')
      const record = f.attempts.at(-1)?.handoff
      expect(record?.inputs).toContainEqual(
        expect.objectContaining({ id: 'locked-test', kind: 'constraint', group: 'mandatory' })
      )
      expect(record?.audit.withheld.map(({ id }) => id)).not.toContain('gate-command')
    }
  )
  it('is not named to an agent that has to declare a test of its own', async () => {
    const f = new OneOffPipelineRun()
    await f.start(
      {
        handoff: { policy: 'clean' },
        gate: { kind: 'evidence', check: 'fails-at-base-passes-now', attempts: 5 }
      },
      undefined,
      [{ id: 'plan', name: 'Plan', prompt: 'Plan it.', gate: { kind: 'approval' } }]
    )
    const { run } = f
    if (run.stages.plan) {
      run.stages.plan.lockedTest = lockedTest(f)
    }
    f.runs.commitRun(run)
    await f.handOver(0)
    await f.answer('approve')
    const prompt = f.starts.at(-1)?.prompt
    expect(prompt).toContain('Declare your reproduction test')
    expect(prompt).not.toContain('leave the file as it is')
    expect(f.attempts.at(-1)?.handoff?.inputs.map(({ id }) => id)).not.toContain('locked-test')
  })
})
