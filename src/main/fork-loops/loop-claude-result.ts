import { z } from 'zod'
import type { LoopCallUsage } from './loop-call-meter'

// Seen in the interactive SDK's result frames. That `claude -p --output-format json` prints the same
// object, also when it stops at --max-budget-usd, has not been checked against a live run.
const ResultSchema = z.object({
  type: z.literal('result'),
  subtype: z.string().optional(),
  is_error: z.boolean().optional(),
  result: z.string().optional(),
  total_cost_usd: z.number().optional(),
  modelUsage: z.record(z.string(), z.unknown()).optional()
})

export type ClaudeResult = {
  /** Null when the CLI ended without an answer. */
  reply: string | null
  usage: LoopCallUsage | null
  model: string | null
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/** Reads the one JSON object `claude -p` prints; null when stdout holds none. */
export function parseClaudeResult(stdout: string): ClaudeResult | null {
  const text = stdout.trim()
  const lastLine = text.split('\n').at(-1) ?? ''
  const parsed = [text, lastLine]
    .map((candidate) => ResultSchema.safeParse(parseJson(candidate)).data)
    .find((result) => result !== undefined)
  if (!parsed) {
    return null
  }
  const { subtype = 'success', is_error: isError = false, result, total_cost_usd: cost } = parsed
  const models = Object.keys(parsed.modelUsage ?? {})
  return {
    reply: subtype === 'success' && !isError ? (result ?? null) : null,
    // a crash reports zero, which only means that nothing was counted
    usage: cost !== undefined && cost > 0 ? { costUsd: cost, quality: 'estimated' } : null,
    model: models.length === 1 ? (models[0] ?? null) : null
  }
}
