import { z } from 'zod'
import { TRACE_COST_METHOD } from '../../../src/shared/trace-cost'
import { readHostMethodReply } from '../host-screen/host-sidebar-feed-operations'
import { rpcResultOrSkip } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'
import type { MobileNativeChatVisualSource } from './mobile-native-chat-visual-read'

const READ_TIMEOUT_MS = 30_000

const known = <Value extends z.ZodType>(value: Value) =>
  z.union([value, z.object({ unknown: z.string() })])
const tokenSum = z.object({ tokens: z.number().nullable(), unknownRequests: z.number() })

/** The part of a report that the phone shows. A newer host's words for a change stay readable. */
const costAnswerSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('not-observed') }),
  z.object({
    status: z.literal('report'),
    report: z.object({
      total: z.object({
        requests: z.number(),
        tokens: z.object({ input: tokenSum, output: tokenSum, cacheRead: tokenSum }),
        cacheReadRatio: known(z.number()),
        prices: z.array(
          z.object({
            currency: z.string(),
            micros: z.number(),
            basis: z.union([
              z.object({ kind: z.literal('charge') }),
              z.object({
                kind: z.literal('estimate'),
                table: z.object({ name: z.string(), version: known(z.string()) })
              })
            ])
          })
        ),
        unpriced: z.object({ requests: z.number(), tokens: z.number().nullable() })
      }),
      recentLosses: z.array(
        z.object({
          id: z.string(),
          turn: known(z.number().nullable()),
          cache: z.object({ lost: z.number(), explanation: known(z.string()) })
        })
      ),
      childrenNotReported: z.number(),
      turnsPartlyCollected: z.number(),
      coverage: z.object({ refused: z.number(), removed: z.number(), missing: z.number() })
    })
  })
])

type MobileChatCostAnswer = z.infer<typeof costAnswerSchema>
export type MobileChatCostReport = Extract<MobileChatCostAnswer, { status: 'report' }>['report']
export type MobileChatCost = MobileChatCostAnswer | { status: 'older-host' } | { status: 'failed' }

const costRead = rpcResultOrSkip({
  name: 'traceObservation.cost-or-skip',
  method: TRACE_COST_METHOD,
  read: rpcResultVariant('trace-cost', costAnswerSchema)
})

export async function readMobileChatCost({
  client,
  sessionId
}: MobileNativeChatVisualSource): Promise<MobileChatCost> {
  try {
    const response = await costRead.request(
      client,
      { session: sessionId },
      { timeoutMs: READ_TIMEOUT_MS, budgetSpansConnect: true }
    )
    const reply = readHostMethodReply(response, costRead.interpret)
    return reply.kind === 'answered'
      ? reply.value
      : { status: reply.kind === 'unavailable' ? 'older-host' : 'failed' }
  } catch {
    return { status: 'failed' }
  }
}
