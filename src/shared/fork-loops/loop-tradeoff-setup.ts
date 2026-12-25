import { tradeoffMetrics } from './adaptive-objective'
import { LOOP_CHECKPOINT_VERSION, type LoopCheckpointPolicy } from './loop-checkpoint-policy'
import { LOOP_NO_PROGRESS_ITERATIONS, type LoopConfig } from './loop-types'

/** Why a loop's results can't be compared as it's set up; the UI and the host word them alike. */
export type TradeoffSetupProblem =
  | 'needs-checkpoints'
  | 'folder-needs-outputs'
  | 'folder-protected-paths'

export type TradeoffSetup = {
  config: Pick<LoopConfig, 'adaptive' | 'checkpoints' | 'protectedPaths'>
  workspaceKind: 'git' | 'folder'
}

/** What a loop with trade-offs keeps unless it says otherwise. */
export const TRADEOFF_CHECKPOINT_POLICY: LoopCheckpointPolicy = {
  version: LOOP_CHECKPOINT_VERSION,
  // an allowance of 0 would stop at the first result that trades the goal's own number away
  explorationIterations: LOOP_NO_PROGRESS_ITERATIONS,
  recovery: 'ask'
}

export function tradeoffSetupProblem({
  config,
  workspaceKind
}: TradeoffSetup): TradeoffSetupProblem | null {
  if (tradeoffMetrics(config.adaptive?.objective).length === 0) {
    return null
  }
  if (!config.checkpoints) {
    return 'needs-checkpoints'
  }
  if (workspaceKind === 'git') {
    return null
  }
  if (!config.checkpoints.outputs?.length) {
    return 'folder-needs-outputs'
  }
  return config.protectedPaths?.length ? 'folder-protected-paths' : null
}

/** For the CLI and the host's errors; the UI translates the code. */
export const TRADEOFF_SETUP_PROBLEM_TEXT: Record<TradeoffSetupProblem, string> = {
  'needs-checkpoints': 'Trade-offs compare checkpoints, so the loop has to keep them',
  'folder-needs-outputs':
    'A folder workspace has no history, so name the files to keep for each result',
  'folder-protected-paths':
    "Trade-offs can't be used with protected paths in a folder workspace, where they can't be checked"
}
