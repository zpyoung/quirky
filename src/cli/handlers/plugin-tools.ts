import { toolRequest, toolResult, toolCatalog } from '../../shared/plugins/plugin-tools'
import { projectScope } from '../../shared/plugins/project-catalog'
import type { CommandHandler, HandlerContext } from '../dispatch'
import { getOptionalJsonFlag, getRequiredStringFlag } from '../flags'
import { RuntimeClientError } from '../runtime/types'
import { readQuirkyCliVersion } from '../cli-version'

// A live bridge stays on the generation that supplied its instructions and schemas.
// The owner rechecks the generation, grants, and authenticated caller on every call.
export async function connectTools(ctx: HandlerContext) {
  const pluginKey = getRequiredStringFlag(ctx.flags, 'key')
  const projectKey = projectScope.parse(getRequiredStringFlag(ctx.flags, 'project'))
  const rows = await ctx.client.call<{ pluginKey: string; tools?: string; generation?: string }[]>(
    'plugins.list',
    null
  )
  const plugin = rows.result.find((p) => p.pluginKey === pluginKey)
  if (!plugin?.tools || !plugin.generation) {
    throw new RuntimeClientError('not_found', `No active tool catalog for ${pluginKey}`)
  }
  const generation = plugin.generation
  async function send(request: unknown) {
    return (
      await ctx.client.call<unknown>('plugins.tools', {
        pluginKey,
        generation,
        request: toolRequest.parse(request)
      })
    ).result
  }
  async function list() {
    return toolCatalog.parse(await send({ method: 'list', projectKey }))
  }
  const catalog = await list()
  async function call(name: string, input: unknown) {
    if (!catalog.tools.some((tool) => tool.name === name)) {
      throw new RuntimeClientError(
        'invalid_argument',
        `Unknown tool ${name} for ${pluginKey}. The plugin on this host may be older.`
      )
    }
    return toolResult.parse(await send({ method: 'call', projectKey, name, input }))
  }
  return { catalog, list, call }
}

export const listTools: CommandHandler = async (ctx) => {
  const { catalog } = await connectTools(ctx)
  console.log(
    ctx.json
      ? JSON.stringify(catalog)
      : [
          catalog.skill.instructions,
          ...catalog.tools.map(
            (t) => `${t.name} — ${t.description}\n  ${JSON.stringify(t.inputSchema)}`
          )
        ].join('\n')
  )
}

export const callTool: CommandHandler = async (ctx) => {
  const name = getRequiredStringFlag(ctx.flags, 'tool')
  let input: unknown
  try {
    input = JSON.parse(getOptionalJsonFlag(ctx.flags, 'input') ?? '{}')
  } catch {
    throw new RuntimeClientError('invalid_argument', 'Pass a JSON object with --input')
  }
  const result = await (await connectTools(ctx)).call(name, input)
  console.log(
    ctx.json
      ? JSON.stringify(result)
      : result.ok
        ? JSON.stringify(result.value, null, 2)
        : result.message
  )
  if (!result.ok) {
    process.exitCode = 1
  }
}

export const serveTools: CommandHandler = async (ctx) => {
  const { catalog, list, call } = await connectTools(ctx)
  const { Server } = await import('@modelcontextprotocol/sdk/server/index.js')
  const { StdioServerTransport } = await import('@modelcontextprotocol/sdk/server/stdio.js')
  const { ListToolsRequestSchema, CallToolRequestSchema } =
    await import('@modelcontextprotocol/sdk/types.js')
  const server = new Server(
    { name: catalog.skill.name, version: readQuirkyCliVersion() ?? '0.0.0' },
    { capabilities: { tools: {} }, instructions: catalog.skill.instructions }
  )
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: (await list()).tools }))
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const result = await call(params.name, params.arguments ?? {})
    return { isError: !result.ok, content: [{ type: 'text', text: JSON.stringify(result) }] }
  })
  const ended = new Promise<void>((resolve) => {
    process.stdin.once('end', resolve)
    process.stdin.once('close', resolve)
  })
  await server.connect(new StdioServerTransport())
  await ended
  await server.close()
}
