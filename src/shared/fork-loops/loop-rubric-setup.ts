import type { TuiAgent } from '../tui-agent'
import type { LoopConfig } from './loop-types'

/** Why a loop's rubric can't be judged as it's set up; the UI and the host word them alike. */
export type RubricSetupProblem =
  | 'assessor-agent'
  | 'cost-cap-unmetered'
  | 'folder-diff'
  | 'folder-protected-paths'
  | 'pairwise-needs-snapshots'
  | 'screenshots'

export type RubricSetup = {
  config: Pick<LoopConfig, 'adaptive' | 'caps' | 'protectedPaths'>
  workspaceKind: 'git' | 'folder'
  agent: TuiAgent
  /** Whether the host charges each assessor call to the loop's budget. */
  callsAreMetered: boolean
}

export function rubricSetupProblem(setup: RubricSetup): RubricSetupProblem | null {
  const { config, workspaceKind, agent, callsAreMetered } = setup
  const objective = config.adaptive?.objective
  const comparison = objective?.kind === 'improve' ? objective.comparison : undefined
  const probes = comparison
    ? [comparison]
    : objective?.kind === 'complete'
      ? objective.signals.flatMap(({ probe }) => (probe.kind === 'rubric' ? [probe.rubric] : []))
      : []
  if (probes.length === 0) {
    return null
  }
  // Codex judges its own loops, and its CLI has no proven mode without tools
  if (agent === 'codex') {
    return 'assessor-agent'
  }
  if (config.caps.maxCostUsd !== undefined && !callsAreMetered) {
    return 'cost-cap-unmetered'
  }
  if (workspaceKind === 'folder' && config.protectedPaths?.length) {
    return 'folder-protected-paths'
  }
  // only an Improve goal has an earlier version to beat, and only Git keeps what it looked like
  if (probes.some(({ pairwise }) => pairwise) && (!comparison || workspaceKind === 'folder')) {
    return 'pairwise-needs-snapshots'
  }
  const kinds = new Set(probes.flatMap(({ artifacts }) => artifacts.map(({ kind }) => kind)))
  if (kinds.has('screenshot')) {
    return 'screenshots'
  }
  return workspaceKind === 'folder' && kinds.has('diff') ? 'folder-diff' : null
}

/** For the CLI and the host's errors; the UI translates the code. */
export const RUBRIC_SETUP_PROBLEM_TEXT: Record<RubricSetupProblem, string> = {
  'assessor-agent':
    "A Codex loop can't use a rubric yet, because its assessor can't be run without tools",
  'cost-cap-unmetered': "This host can't count a rubric's own cost against the loop's cost cap",
  'folder-diff': 'A folder workspace has no diff for a rubric to read',
  'folder-protected-paths':
    "A rubric can't be used with protected paths in a folder workspace, where they can't be checked",
  'pairwise-needs-snapshots':
    'Two versions can only be compared for an Improve goal in a Git workspace, which keeps the earlier ones',
  screenshots: "This host's assessor can't read screenshots yet"
}
