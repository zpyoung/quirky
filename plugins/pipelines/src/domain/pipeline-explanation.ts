import { BUILT_IN_TIER_DEFAULTS, type TierCandidate, type TierOverrides } from './model-families'
import { pipelineCommands } from './pipeline-commands'
import { stageHandoff, type StageSide } from './stage-sides'
import {
  pipelineNeedsGit,
  type CastSelector,
  type PipelineDefinition,
  type PipelineStage,
  type StageCast,
  type StageSkipCondition
} from './pipeline-schema'

function agentLabel({ agent, model, effort }: TierCandidate): string {
  return [agent, model, effort].filter(Boolean).join(' ')
}

function selectorLabel(selector: CastSelector, tiers: TierOverrides): string {
  if (selector.kind === 'agent') {
    return agentLabel(selector)
  }
  switch (selector.rule) {
    case 'any':
      return 'any enabled agent'
    case 'different-family':
      return "an agent whose model family differs from the work's author"
    case 'cheap-tier':
    case 'strong-tier': {
      const tier = selector.rule === 'cheap-tier' ? 'cheap' : 'strong'
      const candidates = tiers[tier]?.length ? tiers[tier] : BUILT_IN_TIER_DEFAULTS[tier]
      return `${tier} tier: the first enabled of ${candidates.map(agentLabel).join(', ')}`
    }
  }
}

function agentsFor(cast: StageCast | null, tiers: TierOverrides): string[] {
  return cast
    ? [cast.primary, ...cast.fallbacks].map((selector) => selectorLabel(selector, tiers))
    : ['the default worker agent, or any enabled agent']
}

type Instructions = { cast: StageCast | null; skill: string | null; prompt: string | null }

function workOf(stage: PipelineStage): [StageSide, Instructions][] {
  if (!stage.rounds) {
    return [['work', stage]]
  }
  return stage.rounds.mode === 'single-agent'
    ? [['work', stage.rounds.agent]]
    : [
        ['check', stage.rounds.check],
        ['fix', stage.rounds.fix]
      ]
}

const INHERITS = {
  continue: 'the same session while it is running, otherwise the goal, verified failures and notes',
  handoff: 'the goal, verified failures and the notes of the session before it',
  'evidence-only': 'the goal and the failures Quirky verified, without notes',
  clean: 'the goal, constraints and approved inputs only',
  adaptive: 'chosen at each new session from how the last one went'
} as const

const AFTER_A_FAILED_CHECK = {
  advise: 'records whether the approach still pays off, and changes nothing',
  act: 'records whether the approach still pays off, and may go on, start a new session or ask the owner',
  experiment: 'records whether the approach still pays off, and may go on or start a new session'
} as const

function recheckLabel({ max, unavailable }: NonNullable<PipelineStage['recheck']>): string {
  return `its check runs again before a later required stage passes, up to ${max} times for each workspace, and then the owner is asked; a result that can't be confirmed ${unavailable === 'ask' ? 'is shown to the owner' : 'fails that stage'}`
}

function gateLabel({ gate }: PipelineStage): string {
  switch (gate.kind) {
    case 'approval':
      return 'the owner approves it'
    case 'reviewer':
      return 'a reviewer records a pass for the current commit'
    case 'orchestrator':
      return 'the coordinator advances it'
    case 'evidence':
      return gate.check === 'draft-pr-open'
        ? 'every changed repository has an open draft pull request'
        : `its ${gate.check} check passes, within ${gate.attempts} attempts`
  }
}

function skipLabel(condition: StageSkipCondition): string {
  switch (condition.kind) {
    case 'diff-lines-lt':
      return `fewer than ${condition.lines} lines changed`
    case 'changed-files-match':
      return `every changed file matches ${condition.glob}`
    case 'workspace-kind':
      return 'the workspace is a folder'
    case 'shell':
      return `${JSON.stringify(condition.command)} exits 0`
  }
}

/** What a definition does, with its agent rules, inputs and commands resolved as far as the library knows. */
export function explainPipeline(definition: PipelineDefinition, tiers: TierOverrides) {
  return {
    startsByDefaultFor: definition.defaultFor,
    needsGit: pipelineNeedsGit(definition),
    stages: definition.stages.map((stage) => ({
      id: stage.id,
      name: stage.name,
      required: stage.required,
      sessions: workOf(stage).map(([role, { cast, skill, prompt }]) => {
        const handoff = stageHandoff(stage, role)
        return {
          role,
          skill,
          prompt,
          agents: agentsFor(cast, tiers),
          ...(handoff ? { inherits: INHERITS[handoff.policy] } : {})
        }
      }),
      reads: stage.inputs.map(({ stageId, output }) => {
        const source = definition.stages.find(({ id }) => id === stageId)
        const path = source?.outputs.find(({ key }) => key === output)?.path
        return `${path ?? 'missing file'} (${output} from stage "${stageId}")`
      }),
      writes: stage.outputs.map(({ key, path }) => `${path} (${key})`),
      passesWhen: gateLabel(stage),
      ...(stage.referee ? { afterAFailedCheck: AFTER_A_FAILED_CHECK[stage.referee.mode] } : {}),
      ...(stage.recheck ? { whenTheWorkChangesLater: recheckLabel(stage.recheck) } : {}),
      skippedWhen: stage.skipConditions.map(skipLabel)
    })),
    commands: [...pipelineCommands(definition)].map(([where, command]) => `${where}: ${command}`),
    notChecked:
      'Whether each skill is installed and each agent is enabled is checked only when a stage starts, on the host it runs on.'
  }
}
