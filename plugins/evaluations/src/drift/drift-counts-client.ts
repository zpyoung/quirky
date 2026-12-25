import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'

const count = z.number().int().nonnegative()
/** Strict, so nothing but these numbers can get from another plugin into the panel. */
const driftCounts = z
  .strictObject({
    status: z.literal('ok'),
    detector: z.string().regex(/^run-rules@\d+$/),
    asOfMs: count,
    complete: z.boolean(),
    rules: count,
    true: count,
    disputed: count,
    missed: count,
    unknown: count
  })
  .refine(
    (counts) => counts.true + counts.disputed + counts.missed + counts.unknown <= counts.rules
  )

export type DriftCounts = z.infer<typeof driftCounts>

/** Null when Code Intelligence can't say, whatever the reason. Evaluations works without it. */
export async function readDriftCounts(
  requests: Pick<Context['requests'], 'send'>,
  projectKey: string
): Promise<DriftCounts | null> {
  const answer = await requests
    .send({
      pluginKey: 'quirky.code-intelligence',
      name: 'behavior_drift_counts',
      version: 1,
      projectKey,
      input: {}
    })
    .catch(() => null)
  return answer?.available ? (driftCounts.safeParse(answer.result).data ?? null) : null
}
