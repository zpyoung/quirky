import { useSyncExternalStore } from 'react'
import { translate } from '@/i18n/i18n'
import {
  readLocalRuntimeCapabilitiesOrUnknown,
  subscribeLocalRuntimeCapabilityObservation
} from '@/runtime/local-runtime-capabilities'
import { useAppStore } from '@/store'
import {
  LOOPS_ADAPTIVE_RUNTIME_CAPABILITY,
  LOOPS_BUDGET_RUNTIME_CAPABILITY,
  LOOPS_OBJECTIVE_DRAFT_RUNTIME_CAPABILITY,
  LOOPS_RUBRIC_RUNTIME_CAPABILITY
} from '../../../../shared/fork-loops/capability'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import {
  liveRuntimeHostStatus,
  runtimeHostContactForEntry
} from '../../../../shared/runtime-host-contact'
import type { RubricSetupProblem } from '../../../../shared/fork-loops/loop-rubric-setup'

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
  suggestions: boolean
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
    suggestions: has(LOOPS_OBJECTIVE_DRAFT_RUNTIME_CAPABILITY)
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
        "This host can't compare two versions yet, because a loop doesn't keep its earlier ones."
      )
    case 'screenshots':
      return translate(
        'fork.loops.adaptive.rubric.problem.screenshots',
        "This host's assessor can't read screenshots yet."
      )
  }
}
