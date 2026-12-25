import { CHECKPOINTS_NEED_OBJECTIVE } from '../../shared/fork-loops/loop-checkpoint-policy'
import {
  LoopConfigSchema,
  type LoopConfig,
  type LoopEditPatch
} from '../../shared/fork-loops/loop-types'
import { LoopStoreError, type StoredLoop } from './loop-database'

/** The settings after an edit; a loop made Standard keeps neither its budget nor its policy. */
export function editedLoopConfig(
  current: LoopConfig,
  { name: _name, ...patch }: LoopEditPatch
): LoopConfig {
  const {
    adaptive = current.adaptive,
    checkpoints = current.checkpoints,
    flowQueries = current.flowQueries
  } = patch
  const { budget = adaptive ? current.budget : undefined } = patch
  if (patch.checkpoints && !adaptive) {
    throw new LoopStoreError('loop_invalid_transition', CHECKPOINTS_NEED_OBJECTIVE)
  }
  return LoopConfigSchema.parse({
    ...current,
    ...patch,
    adaptive: adaptive ?? undefined,
    checkpoints: (adaptive && checkpoints) || undefined,
    budget: budget ?? undefined,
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
