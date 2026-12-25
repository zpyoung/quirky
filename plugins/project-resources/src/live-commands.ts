import type { ResourceLocator } from '@quirky/plugin-sdk/live-resources'
import { followResource } from '@quirky/plugin-sdk/resource-follower'
import { z } from 'zod'
import { isReadable, liveBindingOf } from './live-binding'
import { ReferenceRefusal } from './reference-refusal'
import { liveAddressSchema } from './resource-entry'
import { hostCommand, id, projectKey, type Command } from './scoped-command'

/** As long as the host lets one read of a live resource be shown. */
const VIEW_SHOWN_MS = 5 * 60_000

const token = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/)
const locatorSchema: z.ZodType<ResourceLocator> = z.strictObject({
  provider: z.string().min(1).max(200),
  type: token,
  key: token
})
const readable = {
  projectKey,
  resource: z.union([liveAddressSchema, locatorSchema]).refine(isReadable)
}
const subscription = z.string().min(1).max(200)
const readInput = z.strictObject(readable)
const followInput = z.strictObject({
  ...readable,
  subscription: subscription.optional(),
  since: z
    .strictObject({ schema: z.int().positive(), epoch: token, revision: z.int().nonnegative() })
    .optional()
})
const releaseInput = z.strictObject({ projectKey, subscription })
const viewInput = z.strictObject({ projectKey, id })

/**
 * How the home keeps its pins current. The host checks the grants on every call, and nothing that
 * it answers is kept here.
 */
export const liveCommands: Readonly<Record<string, Command>> = {
  'live.follow': hostCommand(
    followInput,
    'read',
    () => null,
    (context, _nothing, input) => followResource(context, input)
  ),
  'live.release': hostCommand(
    releaseInput,
    'read',
    () => null,
    async ({ liveResources }, _nothing, input) => {
      await liveResources.release(input)
      return { status: 'released' }
    }
  ),
  'live.read': hostCommand(
    readInput,
    'read',
    () => null,
    async ({ liveResources }, _nothing, input) => ({
      ...(await liveResources.open(input)),
      at: Date.now()
    })
  ),
  /** The last revision that the owner approved, under today's grants. */
  'live.view': hostCommand(
    viewInput,
    'read',
    ({ resources, input }) => {
      const { source } = resources.require(input.id)
      if (source.kind !== 'record' || liveBindingOf(source)?.kind !== 'view') {
        throw new ReferenceRefusal('invalid_argument')
      }
      return { pluginKey: source.pluginKey, viewId: source.recordId }
    },
    async ({ resourceViews }, view, input) => {
      const at = Date.now()
      const answer = await resourceViews.open({ projectKey: input.projectKey, view })
      return { ...answer, at, expiresAt: at + VIEW_SHOWN_MS }
    }
  )
}
