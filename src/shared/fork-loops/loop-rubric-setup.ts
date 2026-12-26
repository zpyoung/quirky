import type { TuiAgent } from '../tui-agent'
import { LOOP_JUDGE_SUPPORT, rubricAssessorBinary } from './loop-judge-support'
import type { LoopRubricArtifact } from './loop-rubric'
import type { LoopConfig } from './loop-types'

/** Why a loop's rubric can't be judged as it's set up; the UI and the host word them alike. */
export type RubricSetupProblem =
  | 'assessor-agent'
  | 'cost-cap-unmetered'
  | 'folder-diff'
  | 'folder-protected-paths'
  | 'pairwise-needs-snapshots'
  | 'screenshots'
  | 'too-many-screenshots'

const SCREENSHOT_LIMIT = 4

export type RubricSetup = {
  config: Pick<LoopConfig, 'adaptive' | 'caps' | 'protectedPaths'>
  workspaceKind: 'git' | 'folder'
  agent: TuiAgent
  /** Whether the host charges each assessor call to the loop's budget. */
  callsAreMetered: boolean
  /** Whether the host can give its judge a picture. */
  judgeReadsScreenshots: boolean
}

export type JudgedArtifactsProblem = Extract<
  RubricSetupProblem,
  'folder-diff' | 'folder-protected-paths' | 'screenshots'
>

/** Why a model call without tools couldn't read `artifacts`, or would run where paths go unchecked. */
export function judgedArtifactsProblem({
  artifacts,
  workspaceKind,
  protectedPaths,
  judgeReadsScreenshots
}: {
  artifacts: readonly Pick<LoopRubricArtifact, 'kind'>[]
  workspaceKind: RubricSetup['workspaceKind']
  protectedPaths: readonly string[] | undefined
  judgeReadsScreenshots: boolean
}): JudgedArtifactsProblem | null {
  const isFolder = workspaceKind === 'folder'
  if (isFolder && protectedPaths?.length) {
    return 'folder-protected-paths'
  }
  const kinds = new Set(artifacts.map(({ kind }) => kind))
  if (kinds.has('screenshot') && !judgeReadsScreenshots) {
    return 'screenshots'
  }
  return isFolder && kinds.has('diff') ? 'folder-diff' : null
}

export function rubricSetupProblem(setup: RubricSetup): RubricSetupProblem | null {
  const { config, workspaceKind, agent, callsAreMetered, judgeReadsScreenshots } = setup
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
  const binary = rubricAssessorBinary(agent, config.adaptive?.assessor)
  if (binary === null) {
    return 'assessor-agent'
  }
  const support = LOOP_JUDGE_SUPPORT[binary]
  if (config.caps.maxCostUsd !== undefined && (!callsAreMetered || !support.boundsCost)) {
    return 'cost-cap-unmetered'
  }
  const unreadable = judgedArtifactsProblem({
    artifacts: probes.flatMap(({ artifacts }) => artifacts),
    workspaceKind,
    protectedPaths: config.protectedPaths,
    judgeReadsScreenshots
  })
  if (unreadable === 'folder-protected-paths') {
    return unreadable
  }
  // only an Improve goal has an earlier version to beat, and only Git keeps what it looked like
  if (probes.some(({ pairwise }) => pairwise) && (!comparison || workspaceKind === 'folder')) {
    return 'pairwise-needs-snapshots'
  }
  const hasTooMany = probes.some(
    ({ artifacts }) =>
      artifacts.filter(({ kind }) => kind === 'screenshot').length > SCREENSHOT_LIMIT
  )
  return unreadable ?? (hasTooMany ? 'too-many-screenshots' : null)
}

/** For the CLI and the host's errors; the UI translates the code. */
export const RUBRIC_SETUP_PROBLEM_TEXT: Record<RubricSetupProblem, string> = {
  'assessor-agent':
    'No judge that runs without tools is selected for this rubric. Choose Claude as its assessor, or remove the rubric',
  'cost-cap-unmetered': "This host can't count a rubric's own cost against the loop's cost cap",
  'folder-diff': 'A folder workspace has no diff for a rubric to read',
  'folder-protected-paths':
    "A rubric can't be used with protected paths in a folder workspace, where they can't be checked",
  'pairwise-needs-snapshots':
    'Two versions can only be compared for an Improve goal in a Git workspace, which keeps the earlier ones',
  screenshots: "This host's assessor can't read screenshots yet",
  'too-many-screenshots': `A rubric can use at most ${SCREENSHOT_LIMIT} screenshots`
}
