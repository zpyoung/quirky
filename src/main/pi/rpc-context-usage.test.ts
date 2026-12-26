import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { z } from 'zod'
import { PiRpcContextUsage } from './rpc-context-usage'

const statsFrame = z.looseObject({ command: z.literal('get_session_stats'), data: z.unknown() })

/** What Pi last answered about the session in a recorded chat. */
function recordedStats(capture: string): unknown {
  const lines = readFileSync(join(import.meta.dirname, '__fixtures__', `${capture}.jsonl`), 'utf8')
  return lines
    .split('\n')
    .filter(Boolean)
    .flatMap((line) => {
      const { raw } = z.object({ raw: z.string() }).parse(JSON.parse(line))
      const { data } = statsFrame.safeParse(JSON.parse(raw))
      return data?.data === undefined ? [] : [data.data]
    })
    .at(-1)
}

it('reports what a session cost as the estimate it is', () => {
  expect(new PiRpcContextUsage().stats(recordedStats('compaction'), 7)).toContainEqual({
    type: 'context.usage',
    usage: { sessionCost: { usd: 0.018085, capturedAt: 7, quality: 'estimated' } }
  })
})

it('doesn’t report a session Pi has no price for as free', () => {
  const events = new PiRpcContextUsage().stats(recordedStats('provider-fetch-error'), 7)
  expect(
    events.filter((event) => event.type === 'context.usage' && event.usage.sessionCost)
  ).toEqual([])
})
