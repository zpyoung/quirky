// The AI models a person has approved on a host for a plugin's agent, as `quirky plugin models`
// and `quirky plugin approve-model` exchange them. A key travels one way only, from the person's
// terminal to the host that seals it; no answer ever carries one.

import { z } from 'zod'
import {
  MercuryApiKey,
  MercuryIdentifier,
  MercuryRatesSchema,
  type MercuryRates
} from '../mercury-connections'
import { MERCURY_SPEND_MAX_LIMIT_MICROS, type MercurySpendPeriod } from '../mercury-spend'
import { isQualifiedPluginKey } from './plugin-tab-key'

export const PLUGIN_AGENT_EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export const pluginAgentEffortSchema = z.enum(PLUGIN_AGENT_EFFORTS)
export type PluginAgentEffort = z.infer<typeof pluginAgentEffortSchema>

/** The most output one request may ask for, whatever a model allows. */
export const PLUGIN_AGENT_MAX_OUTPUT_TOKENS = 32_768

const pluginAgent = {
  pluginKey: z.string().max(180).refine(isQualifiedPluginKey, 'invalid qualified plugin key'),
  /** The id the plugin declares; may be left out when it declares one agent. */
  agent: z.string().min(1).max(64).optional()
}

export const pluginAgentModelsRequestSchema = z.strictObject(pluginAgent)

export const pluginAgentModelApprovalSchema = z.strictObject({
  ...pluginAgent,
  /** A provider this build may not know, which the host answers for. */
  provider: z.string().min(1).max(64),
  model: MercuryIdentifier,
  protocol: z.enum(['messages', 'chat']).optional(),
  endpoint: z.string().max(2048).optional(),
  billing: z.enum(['token', 'flat']).optional(),
  rates: MercuryRatesSchema.optional(),
  efforts: z.array(pluginAgentEffortSchema).max(PLUGIN_AGENT_EFFORTS.length),
  contextWindow: z.number().int().min(32_768).max(10_000_000),
  maxOutputTokens: z.number().int().min(256).max(PLUGIN_AGENT_MAX_OUTPUT_TOKENS),
  apiKey: MercuryApiKey.optional(),
  /** Left as it is when absent. */
  dailyLimitMicros: z.number().int().min(0).max(MERCURY_SPEND_MAX_LIMIT_MICROS).optional(),
  /** Lets work no person just asked for call the model; left as it is when absent. */
  unattended: z.boolean().optional()
})
export type PluginAgentModelApproval = z.infer<typeof pluginAgentModelApprovalSchema>

export const pluginAgentModelRemovalSchema = z.strictObject({
  ...pluginAgent,
  /** `provider/model`, as the listing names it. */
  model: z.string().min(3).max(600)
})

/** Why a model cannot be used; each one is a different thing for a person to do. */
export type PluginAgentModelProblem =
  | 'missing-credential'
  | 'unavailable-model'
  | 'unsupported-effort'
  | 'unsupported-subscription'
  | 'missing-price'

export type PluginAgentModelRow = {
  /** `provider/model`, the id a chat picks it by. */
  id: string
  /** The host requests go to. */
  destination: string
  efforts: PluginAgentEffort[]
  contextWindow: number
  maxOutputTokens: number
  price:
    | { source: 'your-rates'; rates: MercuryRates }
    | { source: 'price-book'; version: string }
    | { source: 'flat' }
    | { source: 'unknown' }
  problem: PluginAgentModelProblem | null
}

export type PluginAgentModels = {
  /** The agent's title, for a sentence about it. */
  title: string
  models: PluginAgentModelRow[]
  unattended: boolean
  /** This agent's own limits; a limit every agent and profile shares applies as well. */
  spending: { period: MercurySpendPeriod; limitMicros: number | null; usedMicros: number }[]
}

export type PluginAgentModelOutcome =
  /** The desktop app runs this host and has no dialog for models yet, so nothing was decided. */
  | { kind: 'needs-headless-host' }
  | {
      kind: 'refused'
      problem: PluginAgentModelProblem | 'unprotected-credential'
      message: string
    }
  | { kind: 'saved'; models: PluginAgentModels }
