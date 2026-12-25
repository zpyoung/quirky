import { describe, expect, it } from 'vitest'
import type { AcceptanceSignal, AdaptiveLoopConfig } from './adaptive-objective'
import { loopBudgetSetupProblem, type LoopBudgetSetup } from './loop-budget-setup'

const command: AcceptanceSignal['probe'] = {
  kind: 'command',
  command: 'pnpm test',
  timeoutSeconds: 120
}

function complete(probe: AcceptanceSignal['probe'] = command): AdaptiveLoopConfig {
  return {
    version: 1,
    evidenceScope: 'loop',
    objective: {
      kind: 'complete',
      signals: [{ id: 'done', label: 'Done', required: true, runWhen: 'every-iteration', probe }]
    }
  }
}

function problem(config: Partial<LoopBudgetSetup['config']>, agent: 'claude' | 'codex' = 'claude') {
  return loopBudgetSetupProblem({ config: { adaptive: complete(), caps: {}, ...config }, agent })
}

describe('loopBudgetSetupProblem', () => {
  it.each([
    ['required-cost', { caps: { maxCostUsd: 5 }, budget: { required: ['cost'] } }],
    ['required-time-needs-limit', { budget: { required: ['time'] } }],
    [
      'cost-reserve-too-large',
      { caps: { maxCostUsd: 1 }, budget: { finalChecks: { costUsd: 1 } } }
    ],
    [
      'time-reserve-too-large',
      { caps: { maxActiveMinutes: 5 }, budget: { finalChecks: { activeMinutes: 5 } } }
    ],
    // 2 minutes of checks and the time an interrupted turn may take leave nothing for work
    ['time-reserve-too-large', { caps: { maxActiveMinutes: 2.5 }, budget: { required: ['time'] } }],
    [
      'time-reserve-below-checks',
      {
        caps: { maxActiveMinutes: 30 },
        budget: { required: ['time'], finalChecks: { activeMinutes: 1 } }
      }
    ]
  ] satisfies [string, Partial<LoopBudgetSetup['config']>][])('refuses %s', (code, config) => {
    expect(problem(config)).toBe(code)
  })

  it('accepts a small cap by keeping less than the checks could take', () => {
    expect(problem({ caps: { maxActiveMinutes: 1, maxCostUsd: 0.05 } })).toBeNull()
    expect(problem({ caps: { maxActiveMinutes: 30 }, budget: { required: ['time'] } })).toBeNull()
  })

  it('refuses a Codex evaluator only while a cost cap needs its cost bounded', () => {
    const adaptive = complete({ kind: 'evaluator', condition: 'it reads well' })
    expect(problem({ adaptive, caps: { maxCostUsd: 5 } }, 'codex')).toBe('codex-evaluator-cost')
    expect(problem({ adaptive }, 'codex')).toBeNull()
    expect(problem({ adaptive, caps: { maxCostUsd: 5 } })).toBeNull()
  })

  it('names only the problems that stored settings did not have yet', () => {
    const stored = {
      adaptive: complete({ kind: 'evaluator', condition: 'it reads well' }),
      caps: { maxCostUsd: 5 }
    }
    const edited = (config: Partial<LoopBudgetSetup['config']>) =>
      loopBudgetSetupProblem({ config: { ...stored, ...config }, agent: 'codex' }, stored)
    expect(edited({ caps: { maxCostUsd: 9 } })).toBeNull()
    expect(edited({ budget: { finalChecks: { costUsd: 5 } } })).toBe('cost-reserve-too-large')
  })

  it('leaves the caps of a Standard loop alone', () => {
    expect(problem({ adaptive: undefined, caps: { maxActiveMinutes: 0.1 } }, 'codex')).toBeNull()
  })
})
