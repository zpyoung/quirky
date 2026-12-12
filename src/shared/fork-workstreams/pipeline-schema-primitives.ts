import { z } from 'zod'
import type { TuiAgent } from '../tui-agent'
import { isTuiAgent } from '../tui-agent-config'

export const isoTimestampSchema = z.string()

// Persisted records accept any non-empty agent id so older builds never quarantine newer agents.
export const persistedTuiAgentSchema = z.custom<TuiAgent>(
  (value): value is TuiAgent => typeof value === 'string' && value.length > 0,
  { message: 'invalid agent id' }
)
export const strictTuiAgentSchema = z.custom<TuiAgent>((value) => isTuiAgent(value), {
  message: 'Unknown agent'
})

export function obj<T extends z.ZodRawShape>(strict: boolean, shape: T) {
  return strict ? z.strictObject(shape) : z.looseObject(shape)
}
