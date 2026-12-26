import { CHECKPOINTS_NEED_OBJECTIVE } from '../../shared/fork-loops/loop-checkpoint-policy'
import { RACE_NEEDS_ADAPTIVE } from '../../shared/fork-loops/loop-race-config'
import { REFEREE_NEEDS_OBJECTIVE } from '../../shared/fork-loops/loop-referee'
import { RESET_APPROVAL_NEEDS_OBJECTIVE } from '../../shared/fork-loops/loop-reset-approval'
import {
  LoopConfigSchema,
  type LoopConfig,
  type LoopEditPatch
} from '../../shared/fork-loops/loop-types'
import { LoopStoreError, type StoredLoop } from './loop-database'

/** The settings after an edit; a loop made Standard keeps only what a Standard loop can have. */
export function editedLoopConfig(
  current: LoopConfig,
  { name: _name, ...patch }: LoopEditPatch
): LoopConfig {
  const {
    adaptive = current.adaptive,
    checkpoints = current.checkpoints,
    handoff = current.handoff,
    referee = current.referee,
    resetApproval = current.resetApproval,
    flowQueries = current.flowQueries
  } = patch
  const {
    budget = adaptive ? current.budget : undefined,
    agents = adaptive ? current.agents : undefined,
    race = adaptive ? current.race : undefined
  } = patch
  if (patch.checkpoints && !adaptive) {
    throw new LoopStoreError('loop_invalid_transition', CHECKPOINTS_NEED_OBJECTIVE)
  }
  if (patch.referee && !adaptive) {
    throw new LoopStoreError('loop_invalid_transition', REFEREE_NEEDS_OBJECTIVE)
  }
  if (patch.resetApproval && !adaptive) {
    throw new LoopStoreError('loop_invalid_transition', RESET_APPROVAL_NEEDS_OBJECTIVE)
  }
  if (patch.race && !adaptive) {
    throw new LoopStoreError('loop_invalid_transition', RACE_NEEDS_ADAPTIVE)
  }
  return LoopConfigSchema.parse({
    ...current,
    ...patch,
    adaptive: adaptive ?? undefined,
    checkpoints: (adaptive && checkpoints) || undefined,
    budget: budget ?? undefined,
    handoff: handoff ?? undefined,
    referee: (adaptive && referee) || undefined,
    agents: agents ?? undefined,
    race: race ?? undefined,
    resetApproval: (adaptive && resetApproval) || undefined,
    // off is stored as absent, so turning off what is already off changes nothing
    flowQueries: flowQueries || undefined
  })
}

/** Counts from what the loop has done, so a cap it already passed still leaves room for `added`. */
export function withAddedIterations(
  { config, iterationsCompleted }: Pick<StoredLoop, 'config' | 'iterationsCompleted'>,
  added: number
): LoopConfig {
  const base = Math.max(config.caps.maxIterations ?? 0, iterationsCompleted)
  return { ...config, caps: { ...config.caps, maxIterations: base + added } }
}
