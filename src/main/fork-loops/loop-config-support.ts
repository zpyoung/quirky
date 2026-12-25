import { BUDGET_NEEDS_ADAPTIVE } from '../../shared/fork-loops/loop-budget-config'
import {
  LOOP_BUDGET_SETUP_PROBLEM_TEXT,
  loopBudgetSetupProblem
} from '../../shared/fork-loops/loop-budget-setup'
import {
  RUBRIC_SETUP_PROBLEM_TEXT,
  rubricSetupProblem
} from '../../shared/fork-loops/loop-rubric-setup'
import {
  COMPETING_DONE_SIGNALS,
  hasCompetingDoneSignals,
  type LoopConfig,
  type LoopCreateInput
} from '../../shared/fork-loops/loop-types'
import { LoopStoreError, type StoredLoop } from './loop-database'
import type { LoopDriverDeps, LoopDriverRuntime } from './loop-driver-types'
import { isLoopEvaluatorAvailable } from './loop-evaluator'

type LoopSetup = {
  agent: LoopCreateInput['agent']
  config: LoopConfig
  workspaceKind: StoredLoop['workspaceKind']
}

/** Refuses settings this host can't enforce, whichever edit brought them together. */
export function assertLoopSupported(
  { agent, config, workspaceKind }: LoopSetup,
  {
    driverDeps,
    runtime
  }: {
    driverDeps: Pick<LoopDriverDeps, 'ledger' | 'meterFor'>
    runtime: Pick<LoopDriverRuntime, 'closeTerminalTab' | 'sendTerminal'>
  }
): void {
  const refuse = (message: string): never => {
    throw new LoopStoreError('loop_config_unsupported', message)
  }
  if (config.budget && !config.adaptive) {
    refuse(BUDGET_NEEDS_ADAPTIVE)
  }
  const problem = rubricSetupProblem({
    config,
    workspaceKind,
    agent,
    callsAreMetered: driverDeps.meterFor !== undefined
  })
  if (problem) {
    refuse(RUBRIC_SETUP_PROBLEM_TEXT[problem])
  }
  const budgetProblem = driverDeps.ledger && loopBudgetSetupProblem({ config, agent })
  if (budgetProblem) {
    refuse(LOOP_BUDGET_SETUP_PROBLEM_TEXT[budgetProblem])
  }
  const mustEndTurns = config.adaptive && config.budget?.required?.includes('time')
  if (mustEndTurns && (!runtime.closeTerminalTab || !runtime.sendTerminal)) {
    refuse("This host can't end an agent's turn, so a time limit can't be required while work runs")
  }
}

/** Refuses a goal nothing here can judge. */
export function assertLoopJudgeable(
  { agent, config }: Pick<LoopSetup, 'agent' | 'config'>,
  isEvaluatorAvailable: (agent: LoopCreateInput['agent']) => boolean = isLoopEvaluatorAvailable
): void {
  if (hasCompetingDoneSignals(config)) {
    throw new LoopStoreError('loop_invalid_transition', COMPETING_DONE_SIGNALS)
  }
  const objective = config.adaptive?.objective
  const evaluates =
    config.done.evaluator !== undefined ||
    (objective?.kind === 'complete' &&
      objective.signals.some((signal) => signal.probe.kind !== 'command')) ||
    (objective?.kind === 'improve' && objective.comparison !== undefined)
  if (evaluates && !isEvaluatorAvailable(agent)) {
    throw new LoopStoreError(
      'loop_evaluator_unavailable',
      `No evaluator CLI is installed for ${agent}`
    )
  }
}
