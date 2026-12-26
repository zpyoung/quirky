import { afterEach, expect, it } from 'vitest'
import { budgetOf, scriptTurns, TESTS_PASS } from './loop-budget.test-support'
import { closeHarnessDatabases, createHarness } from './loop-driver.test-support'
import type { LoopEvaluatorCli } from './loop-evaluator'

afterEach(closeHarnessDatabases)

it('still pays an evaluator and a critic from the reserve once a worker used up the cost limit', async () => {
  const bounds: Record<string, number | null> = {}
  const critic: LoopEvaluatorCli = {
    run: async ({ input, args }) => {
      bounds.critic = Number(args[args.indexOf('--max-budget-usd') + 1])
      const nonce = /RESULT-([0-9a-f]+):/.exec(input)?.[1]
      const objection = {
        claim: 'It divides by zero.',
        requirement: 'an empty list has a mean of 0',
        artifact: 'report',
        quote: 'Check tests passed.'
      }
      return {
        ok: true,
        stdout: `RESULT-${nonce}: ${JSON.stringify({ objections: [objection] })}`,
        usage: { costUsd: 0.9, quality: 'reported' }
      }
    }
  }
  const h = createHarness({
    paid: true,
    tree: () => `tree-${h.prompts.length}`,
    actsOnPlans: { critic },
    config: {
      done: {},
      caps: { maxCostUsd: 4 },
      adaptive: {
        ...TESTS_PASS,
        objective: {
          kind: 'complete',
          signals: [
            {
              id: 'tests',
              required: true,
              runWhen: 'every-iteration',
              probe: { kind: 'command', command: 'pnpm test', timeoutSeconds: 60 }
            },
            {
              id: 'done',
              required: true,
              runWhen: 'every-iteration',
              probe: { kind: 'evaluator', condition: 'an empty list has a mean of 0' }
            }
          ]
        }
      },
      agents: {
        version: 1,
        exploration: 'keep-going',
        pool: [],
        maxChanges: 4,
        critic: {
          agent: 'claude',
          model: 'opus',
          artifacts: [{ id: 'report', kind: 'test-report' }],
          maxRounds: 3
        }
      }
    }
  })
  h.tools.evaluate.mockImplementation(async ({ grant }) => {
    bounds.evaluator = grant?.maxCostUsd ?? null
    grant?.report({ costUsd: 0.2, quality: 'reported' })
    return { verdict: 'met', reason: 'ok' }
  })
  scriptTurns(h, [{ ms: 1000, costUsd: 4 }])
  await h.run()

  // $1.25 is kept back, and the evaluator took $0.20 of it before the critic asked
  expect(bounds).toEqual({ evaluator: 0.25, critic: 1 })
  const { operations } = h.ledger.read(h.row()).state
  expect(
    Object.values(operations).map(({ request, state }) => [request.kind, request.pool, state])
  ).toEqual([
    ['worker', 'work', 'settled'],
    ['check', 'final', 'settled'],
    ['evaluator', 'final', 'settled'],
    ['reviewer', 'final', 'settled']
  ])
  expect(budgetOf(h).costMicros).toMatchObject({ spent: 5_100_000, held: 0, remaining: 0 })
  expect(h.row()).toMatchObject({ state: 'paused', pauseReason: 'cap-cost' })
  expect(h.prompts).toHaveLength(1)
})
