import type { Context } from '@quirky/plugin-sdk'
import {
  RESOURCE_TOOL_INSTRUCTIONS,
  RESOURCE_TOOLS,
  runResourceTool
} from '@quirky/plugin-sdk/resource-catalog'
import {
  RESOURCE_VIEW_TOOL_INSTRUCTIONS,
  RESOURCE_VIEW_TOOLS,
  runResourceViewTool
} from '@quirky/plugin-sdk/resource-views'
import {
  RUN_DELIVERY_INSTRUCTIONS,
  RUN_DELIVERY_TOOL,
  runDeliveryTool,
  type LiveOpen
} from './run-delivery-tool.ts'

const CATALOG = {
  skill: {
    name: 'run-history',
    instructions: `${RUN_DELIVERY_INSTRUCTIONS} ${RESOURCE_TOOL_INSTRUCTIONS} ${RESOURCE_VIEW_TOOL_INSTRUCTIONS}`
  },
  tools: [RUN_DELIVERY_TOOL, ...RESOURCE_TOOLS, ...RESOURCE_VIEW_TOOLS]
}

/**
 * One known question has a tool of its own. For everything else an agent asks the host what it may
 * read, so its prompt holds six short tools and never the list of resources.
 */
export async function runAgentTool(
  ctx: LiveOpen &
    Pick<Context, 'resourceCatalog'> & {
      resourceViews: Pick<Context['resourceViews'], 'preview' | 'list'>
    },
  projectKey: string,
  request: unknown
) {
  if (
    typeof request === 'object' &&
    request !== null &&
    'method' in request &&
    request.method === 'list'
  ) {
    return CATALOG
  }
  return (
    (await runResourceTool(ctx, request, { projectKey })) ??
    (await runResourceViewTool(ctx, request, { projectKey })) ??
    runDeliveryTool(ctx, projectKey, request)
  )
}
