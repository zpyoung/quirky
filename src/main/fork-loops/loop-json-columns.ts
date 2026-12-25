import type { z } from 'zod'
import { AdaptiveLoopConfigSchema } from '../../shared/fork-loops/adaptive-objective'
import { LoopCheckpointPolicySchema } from '../../shared/fork-loops/loop-checkpoint-policy'
import { LoopHandoffConfigSchema } from '../../shared/fork-loops/loop-handoff'
import { LoopRefereeConfigSchema } from '../../shared/fork-loops/loop-referee'
import { LoopConfigSchema, type LoopConfig } from '../../shared/fork-loops/loop-types'
import { withStoredBudget } from './loop-adaptive-columns'

export function nullableJson(value: unknown): string | null {
  return value === null || value === undefined ? null : JSON.stringify(value)
}

export function parseJson<T>(schema: z.ZodType<T>, text: string): T {
  return schema.parse(JSON.parse(text))
}

/** The config without what other columns own, because older builds cannot parse it. */
export function encodeConfig({
  adaptive: _adaptive,
  checkpoints: _checkpoints,
  budget: _budget,
  handoff: _handoff,
  referee: _referee,
  flowQueries: _flowQueries,
  ...config
}: LoopConfig): string {
  return JSON.stringify(config)
}

type StoredConfigRow = Parameters<typeof withStoredBudget>[1] & {
  config_json: string
  adaptive_json: string | null
  checkpoints_json: string | null
  handoff_json: string | null
  referee_json: string | null
  flow_queries: number
}

/** Puts back what `encodeConfig` left to other columns. */
export function readStoredConfig(row: StoredConfigRow): LoopConfig {
  const optional = <T>(schema: z.ZodType<T>, text: string | null) =>
    text === null ? null : parseJson(schema, text)
  const adaptive = optional(AdaptiveLoopConfigSchema, row.adaptive_json)
  const checkpoints = optional(LoopCheckpointPolicySchema, row.checkpoints_json)
  const handoff = optional(LoopHandoffConfigSchema, row.handoff_json)
  const referee = optional(LoopRefereeConfigSchema, row.referee_json)
  return {
    ...withStoredBudget(parseJson(LoopConfigSchema, row.config_json), row),
    ...(adaptive ? { adaptive } : {}),
    ...(checkpoints ? { checkpoints } : {}),
    ...(handoff ? { handoff } : {}),
    ...(referee ? { referee } : {}),
    ...(row.flow_queries === 1 ? { flowQueries: true } : {})
  }
}
