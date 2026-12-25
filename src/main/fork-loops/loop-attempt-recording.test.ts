import { afterEach, describe, expect, it } from 'vitest'
import { adaptiveLoop, scriptTurns } from './loop-budget.test-support'
import { closeHarnessDatabases, createHarness, FAIL, PASS } from './loop-driver.test-support'

afterEach(closeHarnessDatabases)

const settled = (lastAssistantMessage: string) => ({
  kind: 'settled' as const,
  settledAt: 0,
  lastAssistantMessage
})

describe('what an adaptive loop files about its attempts', () => {
  it('keeps what the agent claimed apart from what the host verified', async () => {
    const h = createHarness({
      paid: true,
      config: adaptiveLoop(),
      tree: () => 'same',
      checks: [FAIL, PASS]
    })
    scriptTurns(h, [
      {
        costUsd: 0.2,
        ending: settled(
          'All tests pass now.\nLOOP_APPROACH: clear the cache\nLOOP_HYPOTHESIS: the cache is stale\napi_key=abcdef123456'
        )
      },
      {
        costUsd: 0.3,
        ending: settled('LOOP_APPROACH: use token=hunter2secret')
      }
    ])
    await h.run()

    const { attempts } = h.attempts.report(h.row())
    expect(attempts).toMatchObject([
      {
        disposition: 'unchanged',
        claimed: { approach: 'clear the cache', hypothesis: 'the cache is stale' },
        verified: { observations: [{ id: 'tests', source: 'check', outcome: 'failed' }] },
        cost: { micros: 200_000, quality: 'estimated' },
        actionTaken: 'started another attempt'
      },
      {
        disposition: 'advanced',
        verified: { observations: [{ outcome: 'passed' }] },
        cost: { micros: 300_000 },
        actionTaken: 'completed the loop'
      }
    ])
    const stored = JSON.stringify(
      h.database.connection().prepare('SELECT attempt_json FROM loop_attempts').all()
    )
    expect(stored).not.toContain('abcdef123456')
    expect(stored).not.toContain('hunter2secret')
  })

  it('asks for a claim but never repeats an earlier one to a fresh worker', async () => {
    const h = createHarness({
      paid: true,
      config: adaptiveLoop({ sessionPolicy: 'fresh' }),
      tree: () => 'same',
      checks: [FAIL, PASS]
    })
    h.steps.push(settled('LOOP_APPROACH: clear the cache\nLOOP_HYPOTHESIS: the cache is stale'))
    await h.run()

    expect(h.prompts).toHaveLength(2)
    expect(h.prompts[0]?.prompt).toContain('LOOP_HYPOTHESIS')
    expect(h.prompts[1]?.prompt).not.toContain('clear the cache')
    expect(h.prompts[1]?.prompt).not.toContain('the cache is stale')
  })

  it('reports stagnation without acting on it', async () => {
    const h = createHarness({
      paid: true,
      config: adaptiveLoop({ caps: { maxIterations: 5 } }),
      tree: () => 'same',
      checks: Array(5).fill(FAIL)
    })
    await h.run()

    const { attempts, findings } = h.attempts.report(h.row())
    expect(attempts).toHaveLength(5)
    expect(findings.map(({ signal }) => signal)).toContain('stagnation')
    expect(h.row().pauseReason).toBe('cap-iterations')
  })

  it('stops paying for one approach that keeps gaining nothing, unless told to go on', async () => {
    const run = async (noProgress: boolean) => {
      const h = createHarness({
        paid: true,
        config: adaptiveLoop({ noProgress, caps: { maxIterations: 6 } }),
        tree: () => 'same',
        checks: Array(6).fill(FAIL)
      })
      h.steps.push(...Array(6).fill(settled('LOOP_APPROACH: clear the cache')))
      await h.run()
      return h
    }
    const stopped = await run(true)
    expect(stopped.row()).toMatchObject({
      pauseReason: 'no-progress',
      pauseDetail: 'low-value-retries'
    })
    expect(stopped.prompts).toHaveLength(3)
    expect((await run(false)).row().pauseReason).toBe('cap-iterations')
  })
})
