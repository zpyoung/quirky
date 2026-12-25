import { z } from 'zod'
import type {
  ResourceViewPreviewResult,
  ResourceViewReading,
  ResourceViewUnavailable,
  SavedResourceView
} from '../../packages/plugin-sdk/resource-views'
import type { PluginCapabilityKind } from './plugin-capabilities'
import { projectScope } from './project-catalog'
import { isQualifiedPluginKey } from './plugin-tab-key'
import { workflowKey } from './workflow-key'

const pluginKey = z.string().refine(isQualifiedPluginKey, 'must be a publisher.id key')

/** Spread into `contributes`. */
export const resourceViewContributions = {
  resourceViews: z
    .strictObject({
      /** The other plugins that may show this one's saved views. */
      consumers: z.array(pluginKey).max(32)
    })
    .optional()
}

export const resourceViewPreviewParams = z.strictObject({
  projectKey: projectScope,
  /** Checked by the host, which answers with every problem so that the agent can fix them. */
  definition: z.unknown(),
  revises: workflowKey.optional(),
  sample: z.boolean().default(false)
})
export const resourceViewListParams = z.strictObject({ projectKey: projectScope })
export const resourceViewOpenParams = z.strictObject({
  projectKey: projectScope,
  view: z.strictObject({ pluginKey, viewId: workflowKey })
})

const answerOf = <Answer>(...statuses: string[]) =>
  z.custom<Answer>((value) => z.looseObject({ status: z.enum(statuses) }).safeParse(value).success)

export type ResourceViewListResult =
  | { status: 'listed'; views: SavedResourceView[] }
  | ResourceViewUnavailable

const propose: PluginCapabilityKind = 'resourceViews:propose'
const read: PluginCapabilityKind = 'liveResources:read'
/** A plugin may answer another one's request with this, to say whether a pinned view still exists. */
export const RESOURCE_VIEW_LIST = 'resourceViews.list'

export const resourceViewMethods = [
  {
    name: 'resourceViews.preview',
    capability: propose,
    mutation: true,
    params: resourceViewPreviewParams,
    result: answerOf<ResourceViewPreviewResult>('previewed', 'refused', 'unavailable')
  },
  {
    name: RESOURCE_VIEW_LIST,
    capability: propose,
    mutation: false,
    params: resourceViewListParams,
    result: answerOf<ResourceViewListResult>('listed', 'unavailable')
  },
  {
    name: 'resourceViews.open',
    capability: read,
    mutation: false,
    params: resourceViewOpenParams,
    result: answerOf<ResourceViewReading | ResourceViewUnavailable>('open', 'unavailable')
  }
] as const

type ResourceViewManifest = {
  requires?: Record<string, number>
  contributes: {
    resourceViews?: { consumers: string[] }
    liveResourceReads?: unknown[]
    tools?: string
  }
}

export function validateResourceViews(
  { requires, contributes }: ResourceViewManifest,
  has: (kind: string) => boolean,
  reject: (message: string) => void
): void {
  const { resourceViews, liveResourceReads, tools } = contributes
  const uses = requires?.resourceViews
  if (has('resourceViews:propose') !== Boolean(resourceViews) || (resourceViews && !uses)) {
    reject('Proposing resource views requires resourceViews@1, its declaration and its capability')
  }
  if (uses && !liveResourceReads) {
    reject('resourceViews@1 requires liveResourceReads')
  }
  if (resourceViews && !tools) {
    reject('Proposing resource views requires a tool catalog')
  }
}
