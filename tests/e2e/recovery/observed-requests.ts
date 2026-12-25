import { z } from 'zod'

/** One `requests.send` a worker made, and how the host answered it: `unanswered` until it does. */
export type ObservedRequest = { consumer: string; route: string; outcome: string }

const sentRequest = z.looseObject({
  pluginKey: z.string(),
  name: z.string(),
  version: z.number()
})
const requestReply = z.looseObject({ available: z.boolean(), reason: z.string().optional() })

/** Lists a request as it is sent. The returned call makes it and records the answer. */
export function observeRequest(requests: ObservedRequest[], consumer: string, params: unknown) {
  const { pluginKey, name, version } = sentRequest.parse(params)
  const request = { consumer, route: `${pluginKey} ${name}@${version}`, outcome: 'unanswered' }
  requests.push(request)
  return async (call: () => Promise<unknown>): Promise<unknown> => {
    try {
      const value = await call()
      const { available, reason } = requestReply.parse(value)
      request.outcome = available ? 'answered' : (reason ?? 'unknown')
      return value
    } catch (error) {
      request.outcome = error instanceof Error ? error.message : String(error)
      throw error
    }
  }
}
