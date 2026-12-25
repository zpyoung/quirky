import { useSyncExternalStore } from 'react'
import { translate } from '@/i18n/i18n'
import {
  readLocalRuntimeCapabilitiesOrUnknown,
  subscribeLocalRuntimeCapabilityObservation
} from '@/runtime/local-runtime-capabilities'
import { useAppStore } from '@/store'
import {
  LOOPS_AGENT_ROTATION_RUNTIME_CAPABILITY,
  LOOPS_AGENTS_RUNTIME_CAPABILITY,
  LOOPS_ADAPTIVE_RUNTIME_CAPABILITY,
  LOOPS_BUDGET_RUNTIME_CAPABILITY,
  LOOPS_OBJECTIVE_DRAFT_RUNTIME_CAPABILITY,
  LOOPS_CHECKPOINTS_RUNTIME_CAPABILITY,
  LOOPS_RESET_APPROVAL_RUNTIME_CAPABILITY,
  LOOPS_RUBRIC_RUNTIME_CAPABILITY,
  LOOPS_RUBRIC_SCREENSHOTS_RUNTIME_CAPABILITY,
  LOOPS_TRADEOFFS_RUNTIME_CAPABILITY
} from '../../../../shared/fork-loops/capability'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import {
  liveRuntimeHostStatus,
  runtimeHostContactForEntry
} from '../../../../shared/runtime-host-contact'
import type { LoopBudgetSetupProblem } from '../../../../shared/fork-loops/loop-budget-setup'
import type { RubricSetupProblem } from '../../../../shared/fork-loops/loop-rubric-setup'
import type { TradeoffSetupProblem } from '../../../../shared/fork-loops/loop-tradeoff-setup'

/** What a loop's host says it supports; null until it has answered. */
export function useLoopHostCapabilities(
  target: RuntimeClientTarget | null
): readonly string[] | null {
  const environmentId = target?.kind === 'environment' ? target.environmentId : null
  const local = useSyncExternalStore(
    subscribeLocalRuntimeCapabilityObservation,
    readLocalRuntimeCapabilitiesOrUnknown
  )
  const paired = useAppStore((state) =>
    environmentId === null
      ? null
      : (liveRuntimeHostStatus(
          runtimeHostContactForEntry(state.runtimeStatusByEnvironmentId.get(environmentId))
        )?.capabilities ?? null)
  )
  return target?.kind === 'local' ? local : paired
}

export type AdaptiveHostSupport = {
  /** Why the host can't run an adaptive loop; null when it can. */
  blockedReason: string | null
  budget: boolean
  rubric: boolean
  rubricScreenshots: boolean
  suggestions: boolean
  tradeoffs: boolean
  /** Going back to an earlier result. */
  checkpoints: boolean
  resetApproval: boolean
  /** Exploration levels and the critic. */
  agents: boolean
  /** Handing the work to another agent. */
  agentRotation: boolean
}

export function adaptiveHostSupport(capabilities: readonly string[] | null): AdaptiveHostSupport {
  const has = (capability: string): boolean => capabilities?.includes(capability) ?? false
  return {
    blockedReason:
      capabilities === null
        ? translate(
            'fork.loops.adaptive.unavailable.hostChecking',
            'Checking what this host supports.'
          )
        : has(LOOPS_ADAPTIVE_RUNTIME_CAPABILITY)
          ? null
          : translate(
              'fork.loops.adaptive.mode.hostTooOld',
              "This host's Quirky version doesn't support Adaptive loops. Update Quirky on the host, or use Standard."
            ),
    budget: has(LOOPS_BUDGET_RUNTIME_CAPABILITY),
    rubric: has(LOOPS_RUBRIC_RUNTIME_CAPABILITY),
    rubricScreenshots: has(LOOPS_RUBRIC_SCREENSHOTS_RUNTIME_CAPABILITY),
    suggestions: has(LOOPS_OBJECTIVE_DRAFT_RUNTIME_CAPABILITY),
    tradeoffs: has(LOOPS_TRADEOFFS_RUNTIME_CAPABILITY) && has(LOOPS_CHECKPOINTS_RUNTIME_CAPABILITY),
    checkpoints: has(LOOPS_CHECKPOINTS_RUNTIME_CAPABILITY),
    resetApproval: has(LOOPS_RESET_APPROVAL_RUNTIME_CAPABILITY),
    agents: has(LOOPS_AGENTS_RUNTIME_CAPABILITY),
    agentRotation: has(LOOPS_AGENT_ROTATION_RUNTIME_CAPABILITY)
  }
}

/** Says the same as `LOOP_BUDGET_SETUP_PROBLEM_TEXT`, which the CLI prints when the host refuses. */
export function budgetSetupProblemText(problem: LoopBudgetSetupProblem): string {
  switch (problem) {
    case 'codex-evaluator-cost':
      return translate(
        'fork.loops.adaptive.budget.problem.codexEvaluatorCost',
        "A Codex loop with a cost cap can't use an evaluator, because its cost can't be limited"
      )
    case 'required-cost':
      return translate(
        'fork.loops.adaptive.budget.problem.requiredCost',
        "A cost cap can't be required, because nothing can stop an agent's turn at an amount. Use the cost cap alone, which is checked between turns"
      )
    case 'required-time-needs-limit':
      return translate(
        'fork.loops.adaptive.budget.problem.requiredTimeNeedsLimit',
        'A required time limit needs a cap on active minutes'
      )
    case 'cost-reserve-too-large':
      return translate(
        'fork.loops.adaptive.budget.problem.costReserveTooLarge',
        'The cost kept for final checks must be smaller than the cost cap, or no work could start'
      )
    case 'time-reserve-too-large':
      return translate(
        'fork.loops.adaptive.budget.problem.timeReserveTooLarge',
        'The time kept for final checks must be smaller than the time cap, or no work could start'
      )
    case 'time-reserve-below-checks':
      return translate(
        'fork.loops.adaptive.budget.problem.timeReserveBelowChecks',
        'With a required time limit, the time kept for final checks must cover the timeouts of every check'
      )
  }
}

export function rubricSetupProblemText(problem: RubricSetupProblem): string {
  switch (problem) {
    case 'assessor-agent':
      return translate(
        'fork.loops.adaptive.rubric.problem.assessorAgent',
        "A Codex loop can't use a rubric yet, because its assessor can't be run without tools."
      )
    case 'cost-cap-unmetered':
      return translate(
        'fork.loops.adaptive.rubric.problem.costCapUnmetered',
        "This host can't count a rubric's own cost against the loop's cost cap."
      )
    case 'folder-diff':
      return translate(
        'fork.loops.adaptive.rubric.problem.folderDiff',
        'A folder workspace has no diff for a rubric to read.'
      )
    case 'folder-protected-paths':
      return translate(
        'fork.loops.adaptive.rubric.problem.folderProtectedPaths',
        "A rubric can't be used with protected paths in a folder workspace, where they can't be checked."
      )
    case 'pairwise-needs-snapshots':
      return translate(
        'fork.loops.adaptive.rubric.problem.pairwiseNeedsSnapshots',
        'Two versions can only be compared for an Improve goal in a Git workspace, which keeps the earlier ones.'
      )
    case 'screenshots':
      return translate(
        'fork.loops.adaptive.rubric.problem.screenshots',
        "This host's assessor can't read screenshots yet."
      )
    case 'too-many-screenshots':
      return translate(
        'fork.loops.adaptive.rubric.problem.tooManyScreenshots',
        'A rubric can use at most 4 screenshots.'
      )
  }
}

/** Says the same as `TRADEOFF_SETUP_PROBLEM_TEXT`, which the CLI prints when the host refuses. */
export function tradeoffSetupProblemText(problem: TradeoffSetupProblem): string {
  switch (problem) {
    case 'needs-checkpoints':
      return translate(
        'fork.loops.adaptive.tradeoffs.problem.needsCheckpoints',
        'Trade-offs compare checkpoints, so the loop has to keep them.'
      )
    case 'folder-needs-outputs':
      return translate(
        'fork.loops.adaptive.tradeoffs.problem.folderNeedsOutputs',
        'A folder workspace has no history, so name the files to keep for each result.'
      )
    case 'folder-protected-paths':
      return translate(
        'fork.loops.adaptive.tradeoffs.problem.folderProtectedPaths',
        "Trade-offs can't be used with protected paths in a folder workspace, where they can't be checked."
      )
  }
}
