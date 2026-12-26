import { structuralValuesEqualIgnoringUndefined } from '../structural-value-equality'
import { LoopExplorationSchema, type LoopAgentPlan, type LoopCritic } from './loop-agent-plan'

const LEVELS = LoopExplorationSchema.options

const LEVEL_TEXT: Record<LoopAgentPlan['exploration'], string> = {
  'keep-going': 'keep going',
  'new-approach': 'try a new approach',
  'other-agents': 'also try other agents'
}

function memberRelaxations(before: LoopAgentPlan | undefined, after: LoopAgentPlan): string[] {
  return after.pool.flatMap((member) => {
    const old = before?.pool.find(({ id }) => id === member.id)
    if (!old) {
      return [`let another agent work on the loop: ${member.id} (${member.agent})`]
    }
    return structuralValuesEqualIgnoringUndefined(old, member)
      ? []
      : [`changed how agent ${member.id} is started`]
  })
}

function criticRelaxations(
  before: LoopCritic | undefined,
  after: LoopCritic | undefined
): string[] {
  if (!before) {
    return []
  }
  if (!after) {
    return ['removed the critic']
  }
  const { maxRounds: oldRounds, ...old } = before
  const { maxRounds, ...next } = after
  return [
    ...(structuralValuesEqualIgnoringUndefined(old, next)
      ? []
      : ['changed the critic or what it reads']),
    ...(maxRounds > oldRounds
      ? [`raised the critic's rounds from ${oldRounds} to ${maxRounds}`]
      : [])
  ]
}

/**
 * What `after` lets the loop's agents do that `before` didn't, one line each for the loop's history.
 * Tightening the plan is not listed.
 */
export function agentPlanRelaxations(
  before: LoopAgentPlan | undefined,
  after: LoopAgentPlan | undefined
): string[] {
  const critic = criticRelaxations(before?.critic, after?.critic)
  if (!after) {
    return critic
  }
  const oldLevel = before?.exploration ?? 'keep-going'
  const oldChanges = before?.maxChanges
  return [
    ...memberRelaxations(before, after),
    ...(LEVELS.indexOf(after.exploration) > LEVELS.indexOf(oldLevel)
      ? [`let a stalled loop ${LEVEL_TEXT[after.exploration]}`]
      : []),
    ...(after.rotateEvery !== undefined && before?.rotateEvery === undefined
      ? [`let agents take turns every ${after.rotateEvery} iterations`]
      : []),
    ...(oldChanges !== undefined && after.maxChanges > oldChanges
      ? [`raised the limit on changes from ${oldChanges} to ${after.maxChanges}`]
      : []),
    ...critic
  ]
}
