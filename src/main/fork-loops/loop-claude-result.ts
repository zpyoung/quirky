import { z } from 'zod'
import type { LoopCallUsage } from './loop-call-meter'

// Only the interactive SDK's successful frame has been captured. No live run has shown what
// `claude -p --output-format json` prints when it stops at --max-budget-usd, so any shape other than
// that frame gives no reply, and its cost counts as a minimum and never as the whole cost.
const ResultSchema = z.object({
  type: z.literal('result'),
  subtype: z.string().optional().catch(undefined),
  is_error: z.boolean().optional().catch(undefined),
  result: z.string().optional().catch(undefined),
  total_cost_usd: z.number().positive().optional().catch(undefined),
  modelUsage: z.record(z.string(), z.unknown()).optional().catch(undefined)
})

type ClaudeResult = {
  /** Null when the CLI ended without an answer. */
  reply: string | null
  /** Null when it reported no cost: a crash prints zero, which only means nothing was counted. */
  usage: LoopCallUsage | null
  model: string | null
}

function readResult(text: string): z.infer<typeof ResultSchema>[] {
  try {
    const parsed = ResultSchema.safeParse(JSON.parse(text))
    return parsed.success ? [parsed.data] : []
  } catch {
    return []
  }
}

/** Reads the one JSON result `claude -p` prints; null when stdout holds none, or several. */
export function parseClaudeResult(stdout: string, exitedCleanly = true): ClaudeResult | null {
  const whole = readResult(stdout)
  const [result, ...others] = whole.length > 0 ? whole : stdout.split('\n').flatMap(readResult)
  if (!result || others.length > 0) {
    return null
  }
  const { subtype, is_error: isError, total_cost_usd: costUsd } = result
  const answered = exitedCleanly && subtype === 'success' && isError === false
  const reply = answered ? (result.result ?? null) : null
  const models = Object.keys(result.modelUsage ?? {})
  return {
    reply,
    usage:
      costUsd === undefined ? null : { costUsd, quality: reply === null ? 'partial' : 'estimated' },
    model: models.length === 1 ? (models[0] ?? null) : null
  }
}
