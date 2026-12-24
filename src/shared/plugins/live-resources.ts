import { z } from 'zod'
// Types only: phones bundle this module, and their bundler can't see the SDK folder.
import type { ResourceChange, ResourceSnapshot } from '../../packages/plugin-sdk/live-resources'
import { projectScope } from './project-catalog'
import { isQualifiedPluginKey } from './plugin-tab-key'
import { workflowKey } from './workflow-key'

const resourceLocator = z.strictObject({
  provider: z.string().refine(isQualifiedPluginKey),
  type: workflowKey,
  key: workflowKey
})
/** The host reads the rest, so a newer address format gets an answer instead of an error. */
const savedAddress = z.looseObject({ version: z.number().int().positive() })
const resourceCursor = z.strictObject({
  schema: z.number().int().positive(),
  epoch: workflowKey,
  revision: z.number().int().nonnegative()
})

export const liveResourceOpenParams = z.strictObject({
  projectKey: projectScope,
  resource: z.union([resourceLocator, savedAddress]),
  since: resourceCursor.optional()
})

const frame = z.custom<ResourceSnapshot | ResourceChange>(
  (value) =>
    z.looseObject({ contract: z.literal(1), kind: z.enum(['snapshot', 'change']) }).safeParse(value)
      .success
)
export const liveResourceOpenResult = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('open'), frame }),
  z.strictObject({
    status: z.literal('unavailable'),
    reason: z.enum([
      'not_enabled',
      'not_provided',
      'wrong_host',
      'unsupported_client',
      'unsupported_version',
      'replaced',
      'missing',
      'provider_failed'
    ])
  })
])
export type LiveResourceOpenResult = z.infer<typeof liveResourceOpenResult>
