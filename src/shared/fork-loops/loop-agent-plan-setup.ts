import type { TuiAgent } from '../tui-agent'
import { TUI_AGENT_DISPLAY_NAMES } from '../tui-agent-display-names'
import { AGENT_PLAN_NEEDS_ADAPTIVE, usesPool, type LoopCritic } from './loop-agent-plan'
import { judgeSupportForAgent } from './loop-judge-support'
import { judgedArtifactsProblem, type JudgedArtifactsProblem } from './loop-rubric-setup'
import type { LoopConfig } from './loop-types'

export const AGENT_PLAN_SETUP_PROBLEM_TEXT = {
  'needs-adaptive': AGENT_PLAN_NEEDS_ADAPTIVE,
  'needs-no-progress':
    'This level acts when progress stalls. Turn on "Pause after 3 iterations with no changes".',
  'rotation-with-level':
    'Choose either a fixed rotation or a level that acts when progress stalls, not both.',
  'pool-empty': 'Add at least one other agent.',
  'pool-unused':
    'These agents are never used. Choose "Bring in other agents", or say after how many iterations the agent changes.',
  'effort-needs-model': 'Choose a model for {agent} before its effort.',
  'critic-goal':
    'A critic reviews finished work, so it needs a Complete goal, or an Improve goal with a target.',
  'critic-agent': "{agent} can't be a critic, because Quirky can't run it without tools.",
  'critic-folder-diff':
    'A folder workspace has no diff to review. Choose the files the critic should read.',
  'critic-screenshot': "A critic can't read screenshots.",
  'critic-protected-paths':
    "Quirky can't check protected paths in a folder workspace, so a critic can't run with them.",
  'critic-no-checks':
    'The critic should read the output of the checks, but this loop has none. Add a check or choose something else to read.',
  'critic-unmetered': "This host can't count the critic's own cost against the loop's cost cap."
} as const

/** `agent` is set for the problems that are about one agent. */
export type AgentPlanSetupProblem = {
  code: keyof typeof AGENT_PLAN_SETUP_PROBLEM_TEXT
  agent?: TuiAgent
}

export type AgentPlanSetup = {
  config: Pick<LoopConfig, 'adaptive' | 'agents' | 'caps' | 'noProgress' | 'protectedPaths'>
  workspaceKind: 'git' | 'folder'
  /** Whether the host charges each critic call to the loop's budget. */
  callsAreMetered: boolean
}

const CRITIC_ARTIFACT_PROBLEM = {
  'folder-diff': 'critic-folder-diff',
  'folder-protected-paths': 'critic-protected-paths',
  screenshots: 'critic-screenshot'
} as const satisfies Record<JudgedArtifactsProblem, AgentPlanSetupProblem['code']>

function criticProblem(
  { agent, artifacts }: LoopCritic,
  { config, workspaceKind, callsAreMetered }: AgentPlanSetup
): AgentPlanSetupProblem | null {
  const { caps, protectedPaths } = config
  const objective = config.adaptive?.objective
  // nothing else can be accepted, so the critic would never be asked
  const canFinish =
    objective?.kind === 'complete' ||
    (objective?.kind === 'improve' && objective.target !== undefined)
  if (!canFinish) {
    return { code: 'critic-goal' }
  }
  const support = judgeSupportForAgent(agent)
  if (!support.judgesWithoutTools) {
    return { code: 'critic-agent', agent }
  }
  const unreadable = judgedArtifactsProblem({
    artifacts,
    workspaceKind,
    protectedPaths,
    // every finding must quote what it is about, which a picture has no text for
    judgeReadsScreenshots: false
  })
  if (unreadable) {
    return { code: CRITIC_ARTIFACT_PROBLEM[unreadable] }
  }
  const signals = objective.kind === 'complete' ? objective.signals : []
  const hasChecks = [...signals, ...(config.adaptive?.constraints ?? [])].some(
    ({ probe }) => probe.kind === 'command' || probe.kind === 'metric'
  )
  if (!hasChecks && artifacts.some(({ kind }) => kind === 'test-report')) {
    return { code: 'critic-no-checks' }
  }
  return caps.maxCostUsd !== undefined && (!callsAreMetered || !support.boundsCost)
    ? { code: 'critic-unmetered' }
    : null
}

/** Why a loop's agent plan can't work as it's set up, or null. */
export function agentPlanSetupProblem(setup: AgentPlanSetup): AgentPlanSetupProblem | null {
  const { adaptive, agents: plan, noProgress } = setup.config
  if (!plan) {
    return null
  }
  if (!adaptive) {
    return { code: 'needs-adaptive' }
  }
  const { exploration, pool, rotateEvery, critic } = plan
  if (exploration !== 'keep-going' && !noProgress) {
    return { code: 'needs-no-progress' }
  }
  if (exploration !== 'keep-going' && rotateEvery !== undefined) {
    return { code: 'rotation-with-level' }
  }
  const needsPool = usesPool(plan)
  if (needsPool !== pool.length > 0) {
    return { code: needsPool ? 'pool-empty' : 'pool-unused' }
  }
  const unpinned = pool.find(({ model, effort }) => effort !== undefined && model === undefined)
  if (unpinned) {
    return { code: 'effort-needs-model', agent: unpinned.agent }
  }
  return critic ? criticProblem(critic, setup) : null
}

/** For the CLI and the host's errors; the UI translates the code. */
export function agentPlanSetupProblemText({ code, agent }: AgentPlanSetupProblem): string {
  return AGENT_PLAN_SETUP_PROBLEM_TEXT[code].replace(
    '{agent}',
    agent ? TUI_AGENT_DISPLAY_NAMES[agent] : ''
  )
}
