import { z } from 'zod'
import type { ResourceFrame } from '../../packages/plugin-sdk/live-resources'
import type { PluginCapabilityKind } from './plugin-capabilities'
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
export const resourceCursor = z.strictObject({
  schema: z.number().int().positive(),
  epoch: workflowKey,
  revision: z.number().int().nonnegative()
})

export const liveResourceTarget = z.union([resourceLocator, savedAddress])

const FIELD_NAME = '[A-Za-z][A-Za-z0-9_]{0,63}'
/** Dotted paths. An array has no path of its own, so `steps.name` covers every step. */
export const resourceFieldPath = z
  .string()
  .regex(new RegExp(`^${FIELD_NAME}(?:\\.${FIELD_NAME}){0,7}$`))
export const resourceFieldPaths = z
  .array(resourceFieldPath)
  .min(1)
  .max(256)
  .refine((paths) => new Set(paths).size === paths.length, 'must not repeat a field')

export const liveResourceOpenParams = z.strictObject({
  projectKey: projectScope,
  resource: liveResourceTarget,
  since: resourceCursor.optional()
})
export type LiveResourceOpenParams = z.infer<typeof liveResourceOpenParams>

export function frameOf<Kind extends ResourceFrame['kind']>(...kinds: Kind[]) {
  return z.custom<Extract<ResourceFrame, { kind: Kind }>>(
    (value) =>
      z.looseObject({ contract: z.literal(1), kind: z.enum(kinds) }).safeParse(value).success
  )
}
export const liveResourceUnavailableReasons = [
  'not_enabled',
  'not_provided',
  'wrong_host',
  'unsupported_client',
  'unsupported_version',
  'replaced',
  'missing',
  'provider_failed'
] as const
export const liveResourceOpenResult = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('open'), frame: frameOf('snapshot', 'change') }),
  z.strictObject({
    status: z.literal('unavailable'),
    reason: z.enum(liveResourceUnavailableReasons)
  })
])
export type LiveResourceOpenResult = z.infer<typeof liveResourceOpenResult>

const heldSubscription = { projectKey: projectScope, subscription: z.uuid() }

export const liveResourceSubscribeResult = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('subscribed'), subscription: z.uuid() }),
  z.strictObject({
    status: z.literal('unavailable'),
    reason: z.enum([...liveResourceUnavailableReasons, 'too_many_subscriptions'])
  })
])
export type LiveResourceSubscribeResult = z.infer<typeof liveResourceSubscribeResult>

export const liveResourceNextParams = z.strictObject({
  ...heldSubscription,
  /** Kept below the 30 seconds a worker command may take. */
  waitMs: z.number().int().min(0).max(25_000).default(20_000)
})
export const liveResourceNextResult = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('frame'),
    frame: frameOf('snapshot', 'change', 'closed')
  }),
  z.strictObject({ status: z.literal('waiting') }),
  z.strictObject({ status: z.literal('ended') })
])
export type LiveResourceNextResult = z.infer<typeof liveResourceNextResult>

export const liveResourceReleaseParams = z.strictObject(heldSubscription)

export const liveResourceChangedParams = z.strictObject({
  projectKey: projectScope,
  type: workflowKey,
  key: workflowKey
})

const read: PluginCapabilityKind = 'liveResources:read'
const provide: PluginCapabilityKind = 'liveResources:provide'
const nothing = z.null()
/** None of these changes the provider's data. */
export const liveResourceMethods = [
  {
    name: 'liveResources.open',
    capability: read,
    params: liveResourceOpenParams,
    result: liveResourceOpenResult
  },
  {
    name: 'liveResources.subscribe',
    capability: read,
    params: liveResourceOpenParams,
    result: liveResourceSubscribeResult
  },
  {
    name: 'liveResources.next',
    capability: read,
    params: liveResourceNextParams,
    result: liveResourceNextResult
  },
  {
    name: 'liveResources.release',
    capability: read,
    params: liveResourceReleaseParams,
    result: nothing
  },
  {
    name: 'liveResources.changed',
    capability: provide,
    params: liveResourceChangedParams,
    result: nothing
  }
]
/** Reads run for one caller, so a running command that was given the project must back each call. */
export const LIVE_RESOURCE_READS = liveResourceMethods.flatMap(({ name, capability }) =>
  capability === read ? [name] : []
)
