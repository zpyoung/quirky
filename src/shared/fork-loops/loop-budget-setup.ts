import type { TuiAgent } from '../tui-agent'
import { finalCheckTimeMs, LOOP_INTERRUPT_GRACE_MS, loopBudgetTerms } from './loop-budget-terms'
import type { LoopConfig } from './loop-types'

/** Why a loop's limits can't be kept as they're set up. The host refuses these. */
export type LoopBudgetSetupProblem =
  | 'codex-evaluator-cost'
  | 'required-cost'
  | 'required-time-needs-limit'
  | 'cost-reserve-too-large'
  | 'time-reserve-too-large'
  | 'time-reserve-below-checks'

export type LoopBudgetSetup = {
  config: Pick<LoopConfig, 'adaptive' | 'agents' | 'budget' | 'caps'>
  agent: TuiAgent
}

function setupProblems({ config, agent }: LoopBudgetSetup): LoopBudgetSetupProblem[] {
  const { adaptive, budget, caps } = config
  if (!adaptive) {
    return []
  }
  const problems: LoopBudgetSetupProblem[] = []
  if (budget?.required?.includes('cost')) {
    problems.push('required-cost')
  }
  const { limits, strict, finalReserve } = loopBudgetTerms(config)
  const strictTime = strict.includes('activeMs')
  if (strictTime && limits.activeMs === undefined) {
    problems.push('required-time-needs-limit')
  }
  const { objective } = adaptive
  // only the simple evaluator is the loop agent's own CLI; a rubric's judge can bound its cost
  const evaluates =
    objective.kind === 'complete' &&
    objective.signals.some(({ probe }) => probe.kind === 'evaluator')
  if (evaluates && agent === 'codex' && caps.maxCostUsd !== undefined) {
    problems.push('codex-evaluator-cost')
  }
  if (limits.costMicros !== undefined && (finalReserve.costMicros ?? 0) >= limits.costMicros) {
    problems.push('cost-reserve-too-large')
  }
  if (limits.activeMs !== undefined) {
    const reserve = finalReserve.activeMs ?? 0
    if (reserve + (strictTime ? LOOP_INTERRUPT_GRACE_MS : 0) >= limits.activeMs) {
      problems.push('time-reserve-too-large')
    }
    if (strictTime && reserve < finalCheckTimeMs(config)) {
      problems.push('time-reserve-below-checks')
    }
  }
  return problems
}

/** `stored` are the settings an edit starts from; a problem they already have is not the edit's. */
export function loopBudgetSetupProblem(
  { config, agent }: LoopBudgetSetup,
  stored?: LoopBudgetSetup['config']
): LoopBudgetSetupProblem | null {
  const known = stored ? setupProblems({ config: stored, agent }) : []
  return setupProblems({ config, agent }).find((problem) => !known.includes(problem)) ?? null
}

export const LOOP_BUDGET_SETUP_PROBLEM_TEXT: Record<LoopBudgetSetupProblem, string> = {
  'codex-evaluator-cost':
    "A Codex loop with a cost cap can't use an evaluator, because its cost can't be limited",
  'required-cost':
    "A cost cap can't be required, because nothing can stop an agent's turn at an amount. Use the cost cap alone, which is checked between turns",
  'required-time-needs-limit': 'A required time limit needs a cap on active minutes',
  'cost-reserve-too-large':
    'The cost kept for final checks must be smaller than the cost cap, or no work could start',
  'time-reserve-too-large':
    'The time kept for final checks must be smaller than the time cap, or no work could start',
  'time-reserve-below-checks':
    'With a required time limit, the time kept for final checks must cover the timeouts of every check'
}
