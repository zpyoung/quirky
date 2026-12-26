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

const ReplayedInputSchema = z.object({
  type: z.literal('user'),
  isReplay: z.literal(true),
  message: z.object({ content: z.array(z.object({ type: z.string() })) })
})
// the CLI's own words, such as the ones for a picture that it took out after the API refused it
const InsertedReplySchema = z.object({
  type: z.literal('assistant'),
  message: z.object({ model: z.literal('<synthetic>') })
})

type ClaudeResult = {
  /** Null when the CLI ended without an answer. */
  reply: string | null
  /** Null when it reported no cost: a crash prints zero, which only means nothing was counted. */
  usage: LoopCallUsage | null
  model: string | null
  /** How many of the pictures it was given the model saw; absent when the output doesn't say. */
  picturesShown?: number
}

function readFrame(text: string): unknown[] {
  try {
    return [JSON.parse(text)]
  } catch {
    return []
  }
}

function resultsIn(frames: readonly unknown[]): z.infer<typeof ResultSchema>[] {
  return frames.flatMap((frame) => ResultSchema.safeParse(frame).data ?? [])
}

/** The CLI drops a picture it can't decode or the API refuses, and the model answers without it. */
function picturesShownIn(frames: readonly unknown[]): number | undefined {
  const inputs = frames.flatMap((frame) => ReplayedInputSchema.safeParse(frame).data ?? [])
  const [input, ...others] = inputs
  const isChanged = frames.some((frame) => InsertedReplySchema.safeParse(frame).success)
  return input === undefined || others.length > 0 || isChanged
    ? undefined
    : input.message.content.filter(({ type }) => type === 'image').length
}

/** Reads the one JSON result `claude -p` prints; null when stdout holds none, or several. */
export function parseClaudeResult(stdout: string, exitedCleanly = true): ClaudeResult | null {
  const whole = readFrame(stdout)
  const frames = resultsIn(whole).length > 0 ? whole : stdout.split('\n').flatMap(readFrame)
  const [result, ...others] = resultsIn(frames)
  if (!result || others.length > 0) {
    return null
  }
  const { subtype, is_error: isError, total_cost_usd: costUsd } = result
  const answered = exitedCleanly && subtype === 'success' && isError === false
  const reply = answered ? (result.result ?? null) : null
  const models = Object.keys(result.modelUsage ?? {})
  const picturesShown = picturesShownIn(frames)
  return {
    reply,
    usage:
      costUsd === undefined ? null : { costUsd, quality: reply === null ? 'partial' : 'estimated' },
    model: models.length === 1 ? (models[0] ?? null) : null,
    ...(picturesShown === undefined ? {} : { picturesShown })
  }
}
