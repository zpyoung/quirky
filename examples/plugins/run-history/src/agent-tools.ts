import type { Context } from '@quirky/plugin-sdk'
import {
  RESOURCE_TOOL_INSTRUCTIONS,
  RESOURCE_TOOLS,
  runResourceTool
} from '@quirky/plugin-sdk/resource-catalog'
import {
  RUN_DELIVERY_INSTRUCTIONS,
  RUN_DELIVERY_TOOL,
  runDeliveryTool,
  type LiveOpen
} from './run-delivery-tool.ts'

const CATALOG = {
  skill: {
    name: 'run-history',
    instructions: `${RUN_DELIVERY_INSTRUCTIONS} ${RESOURCE_TOOL_INSTRUCTIONS}`
  },
  tools: [RUN_DELIVERY_TOOL, ...RESOURCE_TOOLS]
}

/**
 * One known question has a tool of its own. For everything else an agent asks the host what it may
 * read, so its prompt holds four short tools and never the list of resources.
 */
export async function runAgentTool(
  ctx: LiveOpen & Pick<Context, 'resourceCatalog'>,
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
    runDeliveryTool(ctx, projectKey, request)
  )
}
