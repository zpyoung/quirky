import { z } from 'zod'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'

const automation = z.object({
  id: z.string().min(1),
  name: z.string(),
  enabled: z.boolean(),
  nextRunAt: z.number().finite()
})

const selector = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('self') }),
  z.object({
    kind: z.literal('ssh'),
    targetId: z.string(),
    targetGeneration: z.number().int().positive()
  }),
  z.object({ kind: z.literal('orphan'), issue: z.string() })
])

const listResult = z.object({
  automations: z.array(automation),
  items: z.array(z.object({ automationId: z.string(), selector }))
})

const run = z.object({
  id: z.string(),
  title: z.string(),
  status: z.string(),
  scheduledFor: z.number().finite(),
  error: z.string().nullable(),
  outputSnapshot: z.object({ content: z.string(), truncated: z.boolean() }).nullish()
})

export type HomeAutomation = z.infer<typeof automation>
export type HomeAutomationSelector = z.infer<typeof selector>
export type HomeAutomationRun = z.infer<typeof run>

export const homeAutomationList = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'automation.mobile-home-list',
    method: 'automation.list',
    barrier: 'after-caller-barrier',
    acceptance: 'require-result-or-throw',
    read: rpcResultVariant('mobile-home-automation-list', listResult)
  })
)

export const homeAutomationRuns = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'automation.mobile-home-runs',
    method: 'automation.runs',
    barrier: 'after-caller-barrier',
    acceptance: 'require-result-or-throw',
    read: rpcResultVariant('mobile-home-automation-runs', z.object({ runs: z.array(run) }))
  })
)

export const homeAutomationRunNow = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'automation.mobile-home-run',
    method: 'automation.runNow',
    barrier: 'after-caller-barrier',
    acceptance: 'require-result-or-throw',
    read: rpcResultVariant('mobile-home-automation-run', z.object({ run }))
  })
)

export const homeAutomationUpdate = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'automation.mobile-home-update',
    method: 'automation.update',
    barrier: 'after-caller-barrier',
    acceptance: 'require-result-or-throw',
    read: rpcResultVariant('mobile-home-automation-update', z.object({ automation }))
  })
)
