import {
  agentPlanSetupProblem,
  agentPlanSetupProblemText
} from '../../shared/fork-loops/loop-agent-plan-setup'
import { BUDGET_NEEDS_ADAPTIVE } from '../../shared/fork-loops/loop-budget-config'
import {
  LOOP_BUDGET_SETUP_PROBLEM_TEXT,
  loopBudgetSetupProblem
} from '../../shared/fork-loops/loop-budget-setup'
import {
  LOOP_JUDGE_SUPPORT,
  rubricAssessorBinary
} from '../../shared/fork-loops/loop-judge-support'
import { RACE_NEEDS_ADAPTIVE } from '../../shared/fork-loops/loop-race-config'
import { raceRefusalText, raceSettingsRefusal } from '../../shared/fork-loops/loop-race-eligibility'
import {
  RUBRIC_SETUP_PROBLEM_TEXT,
  rubricSetupProblem
} from '../../shared/fork-loops/loop-rubric-setup'
import {
  TRADEOFF_SETUP_PROBLEM_TEXT,
  tradeoffSetupProblem
} from '../../shared/fork-loops/loop-tradeoff-setup'
import {
  COMPETING_DONE_SIGNALS,
  hasCompetingDoneSignals,
  type LoopConfig,
  type LoopCreateInput
} from '../../shared/fork-loops/loop-types'
import { structuralValuesEqual } from '../../shared/structural-value-equality'
import { LoopStoreError, type StoredLoop } from './loop-database'
import type { LoopDriverDeps, LoopDriverRuntime } from './loop-driver-types'
import { isLoopEvaluatorAvailable } from './loop-evaluator'

type LoopSetup = {
  agent: LoopCreateInput['agent']
  config: LoopConfig
  workspaceKind: StoredLoop['workspaceKind']
}

/**
 * Refuses settings this host can't enforce, whichever edit brought them together. An older build may
 * have stored some that are refused today; an edit of `stored` answers only for what it adds.
 */
export function assertLoopSupported(
  { agent, config, workspaceKind }: LoopSetup,
  {
    driverDeps,
    runtime
  }: {
    driverDeps: Pick<
      LoopDriverDeps,
      'ledger' | 'meterFor' | 'checkpoints' | 'agentServices' | 'raceWorker'
    >
    runtime: Pick<LoopDriverRuntime, 'closeTerminalTab' | 'sendTerminal'>
  },
  stored?: LoopConfig
): void {
  const refuse = (message: string): never => {
    throw new LoopStoreError('loop_config_unsupported', message)
  }
  if (config.budget && !config.adaptive) {
    refuse(BUDGET_NEEDS_ADAPTIVE)
  }
  // without them nothing reads the plan, so accepting it would promise a critic that never runs
  if (
    config.agents &&
    !driverDeps.agentServices &&
    !structuralValuesEqual(config.agents, stored?.agents)
  ) {
    refuse("This host can't change approach, use other agents or run a critic yet")
  }
  const callsAreMetered = driverDeps.meterFor !== undefined
  const agentProblem = agentPlanSetupProblem({ config, workspaceKind, callsAreMetered })
  const hadAgentProblem =
    stored && agentPlanSetupProblem({ config: stored, workspaceKind, callsAreMetered })
  if (agentProblem && agentProblem.code !== hadAgentProblem?.code) {
    refuse(agentPlanSetupProblemText(agentProblem))
  }
  if (config.race && !config.adaptive) {
    refuse(RACE_NEEDS_ADAPTIVE)
  }
  // a newer build may have saved it, and an edit of anything else must still work
  if (config.race && !structuralValuesEqual(config.race, stored?.race)) {
    if (!driverDeps.raceWorker) {
      refuse("This host can't race approaches yet")
    }
    const raceProblem = raceSettingsRefusal(config)
    if (raceProblem) {
      refuse(raceRefusalText(raceProblem))
    }
  }
  if (config.checkpoints && !driverDeps.checkpoints) {
    throw new LoopStoreError(
      'loop_checkpoint_unavailable',
      'This host does not keep loop checkpoints'
    )
  }
  const assessor = rubricAssessorBinary(agent, config.adaptive?.assessor)
  const problem = rubricSetupProblem({
    config,
    workspaceKind,
    agent,
    callsAreMetered,
    judgeReadsScreenshots: assessor === null ? false : LOOP_JUDGE_SUPPORT[assessor].readsPictures
  })
  if (problem) {
    refuse(RUBRIC_SETUP_PROBLEM_TEXT[problem])
  }
  const tradeoffProblem = tradeoffSetupProblem({ config, workspaceKind })
  if (tradeoffProblem) {
    refuse(TRADEOFF_SETUP_PROBLEM_TEXT[tradeoffProblem])
  }
  const budgetProblem = driverDeps.ledger && loopBudgetSetupProblem({ config, agent }, stored)
  if (budgetProblem) {
    refuse(LOOP_BUDGET_SETUP_PROBLEM_TEXT[budgetProblem])
  }
  const mustEndTurns = config.adaptive && config.budget?.required?.includes('time')
  if (mustEndTurns && (!runtime.closeTerminalTab || !runtime.sendTerminal)) {
    refuse("This host can't end an agent's turn, so a time limit can't be required while work runs")
  }
}

/** Whether a model judges part of this loop's goal. */
export function needsEvaluator({ adaptive, done }: LoopConfig): boolean {
  const objective = adaptive?.objective
  return (
    done.evaluator !== undefined ||
    (objective?.kind === 'complete' &&
      objective.signals.some((signal) => signal.probe.kind !== 'command')) ||
    (objective?.kind === 'improve' && objective.comparison !== undefined)
  )
}

/** Whether a rubric or a version comparison judges part of the goal. */
export function needsRubricJudge({ adaptive }: LoopConfig): boolean {
  const objective = adaptive?.objective
  return (
    (objective?.kind === 'complete' &&
      objective.signals.some((signal) => signal.probe.kind === 'rubric')) ||
    (objective?.kind === 'improve' && objective.comparison !== undefined)
  )
}

/** Refuses a goal nothing here can judge. */
export function assertLoopJudgeable(
  { agent, config }: Pick<LoopSetup, 'agent' | 'config'>,
  isEvaluatorAvailable: (agent: LoopCreateInput['agent']) => boolean = isLoopEvaluatorAvailable
): void {
  if (hasCompetingDoneSignals(config)) {
    throw new LoopStoreError('loop_invalid_transition', COMPETING_DONE_SIGNALS)
  }
  const critic = config.agents?.critic?.agent
  // a rubric is judged by the verified tool-free judge; the simple evaluator by the loop's own CLI
  const objective = config.adaptive?.objective
  const simpleJudged =
    config.done.evaluator !== undefined ||
    (objective?.kind === 'complete' &&
      objective.signals.some((signal) => signal.probe.kind === 'evaluator'))
  const resolved = rubricAssessorBinary(agent, config.adaptive?.assessor)
  if (needsRubricJudge(config) && resolved === null) {
    throw new LoopStoreError(
      'loop_evaluator_unavailable',
      'No judge that runs without tools is selected for this rubric. Choose Claude as its assessor, or remove the rubric'
    )
  }
  const judges = [
    ...(simpleJudged ? [agent] : []),
    ...(needsRubricJudge(config) && resolved !== null ? [resolved] : []),
    ...(critic ? [critic] : [])
  ]
  const missing = judges.find((judge) => !isEvaluatorAvailable(judge))
  if (missing) {
    throw new LoopStoreError(
      'loop_evaluator_unavailable',
      `No evaluator CLI is installed for ${missing}`
    )
  }
}
