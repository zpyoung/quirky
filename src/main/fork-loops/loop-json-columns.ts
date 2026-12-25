import type { z } from 'zod'
import { AdaptiveLoopConfigSchema } from '../../shared/fork-loops/adaptive-objective'
import { LoopConfigSchema, type LoopConfig } from '../../shared/fork-loops/loop-types'
import { withStoredSettings } from './loop-adaptive-columns'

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
  agents: _agents,
  race: _race,
  resetApproval: _resetApproval,
  ...config
}: LoopConfig): string {
  return JSON.stringify(config)
}

type StoredConfigRow = Parameters<typeof withStoredSettings>[1] & {
  config_json: string
  adaptive_json: string | null
  flow_queries: number
}

/** Puts back what `encodeConfig` left to other columns. */
export function readStoredConfig(row: StoredConfigRow): LoopConfig {
  return {
    ...withStoredSettings(parseJson(LoopConfigSchema, row.config_json), row),
    ...(row.adaptive_json === null
      ? {}
      : { adaptive: parseJson(AdaptiveLoopConfigSchema, row.adaptive_json) }),
    ...(row.flow_queries === 1 ? { flowQueries: true } : {})
  }
}
