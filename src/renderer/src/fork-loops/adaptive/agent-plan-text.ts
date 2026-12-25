import { translate } from '@/i18n/i18n'
import { getAgentLabel } from '@/lib/agent-catalog'
import {
  agentPlanSetupProblem,
  type AgentPlanSetup,
  type AgentPlanSetupProblem
} from '../../../../shared/fork-loops/loop-agent-plan-setup'
import { rotatesAgents, type LoopAgentPlan } from '../../../../shared/fork-loops/loop-agent-plan'
import type { AdaptiveHostSupport } from './adaptive-host-support'

export function explorationText(level: LoopAgentPlan['exploration']): {
  label: string
  hint: string
} {
  switch (level) {
    case 'keep-going':
      return {
        label: translate('fork.loops.adaptive.agents.level.keepGoing', 'Keep going'),
        hint: translate(
          'fork.loops.adaptive.agents.level.keepGoingHint',
          'One approach at a time. The loop pauses when progress stalls.'
        )
      }
    case 'new-approach':
      return {
        label: translate('fork.loops.adaptive.agents.level.newApproach', 'Try a new approach'),
        hint: translate(
          'fork.loops.adaptive.agents.level.newApproachHint',
          'When progress stalls, the loop starts a new session, then asks for a different approach. It pauses if neither helps.'
        )
      }
    case 'other-agents':
      return {
        label: translate('fork.loops.adaptive.agents.level.otherAgents', 'Bring in other agents'),
        hint: translate(
          'fork.loops.adaptive.agents.level.otherAgentsHint',
          'After those steps, the loop hands the work to the next agent below. Only one agent works at a time.'
        )
      }
  }
}

export function explorationTooOldText(): string {
  return translate(
    'fork.loops.adaptive.agents.host.noExploration',
    "This host's Quirky version can't change approach on its own. Update Quirky on the host."
  )
}

export function rotationTooOldText(): string {
  return translate(
    'fork.loops.adaptive.agents.host.noRotation',
    "This host can't hand work to another agent yet. The loop uses the agent you chose."
  )
}

/** Says the same as `agentPlanSetupProblemText`, which the CLI prints when the host refuses. */
function setupProblemText({ code, agent: id }: AgentPlanSetupProblem): string {
  const agent = id ? getAgentLabel(id) : ''
  switch (code) {
    case 'needs-adaptive':
      return translate(
        'fork.loops.adaptive.agents.problem.needsAdaptive',
        'Exploration, other agents and a critic need an Adaptive loop.'
      )
    case 'needs-no-progress':
      return translate(
        'fork.loops.adaptive.agents.problem.needsNoProgress',
        'This level acts when progress stalls. Turn on "{{setting}}".',
        {
          setting: translate(
            'fork.loops.setup.noProgress',
            'Pause after 3 iterations with no changes'
          )
        }
      )
    case 'rotation-with-level':
      return translate(
        'fork.loops.adaptive.agents.problem.rotationWithLevel',
        'Choose either a fixed rotation or a level that acts when progress stalls, not both.'
      )
    case 'pool-empty':
      return translate(
        'fork.loops.adaptive.agents.problem.poolEmpty',
        'Add at least one other agent.'
      )
    case 'pool-unused':
      return translate(
        'fork.loops.adaptive.agents.problem.poolUnused',
        'These agents are never used. Choose "{{level}}", or say after how many iterations the agent changes.',
        { level: explorationText('other-agents').label }
      )
    case 'effort-needs-model':
      return translate(
        'fork.loops.adaptive.agents.problem.effortNeedsModel',
        'Choose a model for {{agent}} before its effort.',
        { agent }
      )
    case 'critic-goal':
      return translate(
        'fork.loops.adaptive.agents.problem.criticGoal',
        'A critic reviews finished work, so it needs a Complete goal, or an Improve goal with a target.'
      )
    case 'critic-agent':
      return translate(
        'fork.loops.adaptive.agents.problem.criticAgent',
        "{{agent}} can't be a critic, because Quirky can't run it without tools.",
        { agent }
      )
    case 'critic-folder-diff':
      return translate(
        'fork.loops.adaptive.agents.problem.criticFolderDiff',
        'A folder workspace has no diff to review. Choose the files the critic should read.'
      )
    case 'critic-screenshot':
      return translate(
        'fork.loops.adaptive.agents.problem.criticScreenshot',
        "A critic can't read screenshots."
      )
    case 'critic-protected-paths':
      return translate(
        'fork.loops.adaptive.agents.problem.criticProtectedPaths',
        "Quirky can't check protected paths in a folder workspace, so a critic can't run with them."
      )
    case 'critic-no-checks':
      return translate(
        'fork.loops.adaptive.agents.problem.criticNoChecks',
        'The critic should read the output of the checks, but this loop has none. Add a check or choose something else to read.'
      )
    case 'critic-unmetered':
      return translate(
        'fork.loops.adaptive.agents.problem.criticUnmetered',
        "This host can't count the critic's own cost against the loop's cost cap."
      )
  }
}

/** Why the host would refuse the plan, or null. */
export function agentPlanProblemText(
  setup: AgentPlanSetup,
  support: AdaptiveHostSupport
): string | null {
  const { agents: plan } = setup.config
  if (!plan) {
    return null
  }
  // a host that hasn't answered isn't an old one
  if (support.blockedReason === null) {
    if (!support.agents) {
      return explorationTooOldText()
    }
    if (rotatesAgents(plan) && !support.agentRotation) {
      return rotationTooOldText()
    }
  }
  const problem = agentPlanSetupProblem(setup)
  return problem && setupProblemText(problem)
}
