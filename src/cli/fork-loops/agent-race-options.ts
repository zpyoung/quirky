import {
  DEFAULT_MAX_AGENT_CHANGES,
  LoopAgentPlanSchema,
  LoopExplorationSchema,
  type LoopAgentPlan
} from '../../shared/fork-loops/loop-agent-plan'
import {
  agentPlanSetupProblem,
  agentPlanSetupProblemText,
  type AgentPlanSetupProblem
} from '../../shared/fork-loops/loop-agent-plan-setup'
import { LoopRaceConfigSchema, type LoopRaceConfig } from '../../shared/fork-loops/loop-race-config'
import { raceRefusalText, raceSettingsRefusal } from '../../shared/fork-loops/loop-race-eligibility'
import type { LoopConfig, LoopEditPatch } from '../../shared/fork-loops/loop-types'
import { getOptionalStringFlag } from '../flags'
import { RuntimeClientError } from '../runtime/types'
import { readJsonFileOption } from './json-file-option'

type Flags = Map<string, string | boolean>

export const LOOP_AGENT_RACE_VALUE_FLAGS: string[] = ['exploration', 'agents-file', 'race']
/** Switches, so a command that accepts them also lists them in `booleanFlags`. */
export const LOOP_AGENT_RACE_CLEAR_FLAGS: string[] = ['no-agents', 'no-race']

function invalid(message: string): RuntimeClientError {
  return new RuntimeClientError('invalid_argument', message)
}

/** The agent plan to set, null to remove it, or undefined when no flag asks for one. */
export async function readAgentPlanOption(
  flags: Flags,
  cwd: string,
  stored: LoopAgentPlan | undefined
): Promise<LoopAgentPlan | null | undefined> {
  const fromFile = await readJsonFileOption(flags, cwd, {
    fileFlag: 'agents-file',
    clearFlag: 'no-agents',
    noun: 'a usable agent plan',
    schema: LoopAgentPlanSchema
  })
  const requested = getOptionalStringFlag(flags, 'exploration')
  if (requested === undefined) {
    return fromFile
  }
  if (fromFile === null) {
    throw invalid('Choose either --exploration or --no-agents, not both')
  }
  const level = LoopExplorationSchema.safeParse(requested)
  if (!level.success) {
    throw invalid(`--exploration must be one of: ${LoopExplorationSchema.options.join(', ')}`)
  }
  const exploration = level.data
  if (fromFile || !stored) {
    const plan = fromFile ?? { version: 1, pool: [], maxChanges: DEFAULT_MAX_AGENT_CHANGES }
    return { ...plan, exploration }
  }
  const usesPool = exploration === 'other-agents' || stored.rotateEvery !== undefined
  // a lower level is how a person stops the other agents, so it must not fail over their list
  return { ...stored, exploration, pool: usesPool ? stored.pool : [] }
}

/** The race settings to set, null to remove them, or undefined when neither was asked for. */
export function readRaceOption(
  flags: Flags,
  cwd: string
): Promise<LoopRaceConfig | null | undefined> {
  return readJsonFileOption(flags, cwd, {
    fileFlag: 'race',
    clearFlag: 'no-race',
    noun: 'usable race settings',
    schema: LoopRaceConfigSchema
  })
}

/** Where the shared text names a control of the setup form. */
const FLAG_PROBLEM_TEXT: Partial<Record<AgentPlanSetupProblem['code'], string>> = {
  'needs-adaptive': 'Exploration, other agents and a critic need a goal; add --objective',
  'needs-no-progress': 'This exploration level acts when progress stalls, so add --no-progress',
  'pool-empty': 'Add at least one other agent to "pool" in the --agents-file',
  'pool-unused':
    'The agents in "pool" are never used. Use --exploration other-agents, or set "rotateEvery" in the --agents-file'
}

/**
 * Refuses agents and races that `next` can't use on any host, in words that fit the flags. What
 * depends on the workspace or the host is left to the host.
 */
export function assertAgentsAndRaceFit(
  changed: Pick<LoopEditPatch, 'agents' | 'race'>,
  next: Pick<LoopEditPatch, 'adaptive' | 'budget'> &
    Pick<LoopConfig, 'caps' | 'noProgress' | 'protectedPaths'>
): void {
  const { agents, race } = changed
  const config = {
    ...next,
    adaptive: next.adaptive ?? undefined,
    budget: next.budget ?? undefined
  }
  const problem =
    agents &&
    agentPlanSetupProblem({
      config: { ...config, agents },
      workspaceKind: 'git',
      callsAreMetered: true
    })
  if (problem) {
    throw invalid(FLAG_PROBLEM_TEXT[problem.code] ?? agentPlanSetupProblemText(problem))
  }
  const refusal = race && raceSettingsRefusal({ ...config, race })
  if (refusal) {
    throw invalid(
      refusal.code === 'standard-loop'
        ? '--race needs a goal the host can check; add --objective'
        : raceRefusalText(refusal)
    )
  }
}
