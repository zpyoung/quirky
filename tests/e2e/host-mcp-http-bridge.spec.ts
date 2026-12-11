import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { JSONRPCRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { expect, test } from './helpers/quirky-app'
import { waitForSessionReady } from './helpers/store'

test.use({ quirkyAppExtraArgs: ['--password-store=basic', '--use-mock-keychain'] })

test('a saved MCP header authenticates the compiled CLI bridge without leaking on refusal', async ({
  electronApp,
  quirkyPage: page
}) => {
  const credential = `test-${randomUUID()}`
  const failureBody = 'internal authentication diagnostic'
  let accepting = true
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST') {
      res.writeHead(405).end()
      return
    }
    if (!accepting || req.headers['x-test-auth'] !== credential) {
      res.writeHead(401, { 'content-type': 'text/plain' }).end(failureBody)
      return
    }
    let body = ''
    req.setEncoding('utf8')
    for await (const chunk of req) {
      body += String(chunk)
    }
    const parsed = JSONRPCRequestSchema.safeParse(JSON.parse(body))
    if (!parsed.success) {
      res.writeHead(202).end()
      return
    }
    const { id, method, params } = parsed.data
    const result =
      method === 'initialize'
        ? {
            protocolVersion: params?.protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: 'local-fixture', version: '1' }
          }
        : method === 'tools/list'
          ? { tools: [{ name: 'ping', inputSchema: { type: 'object' } }] }
          : method === 'tools/call' && params?.name === 'ping'
            ? { content: [{ type: 'text', text: 'authenticated pong' }] }
            : null
    res.writeHead(200, { 'content-type': 'application/json' }).end(
      JSON.stringify({
        jsonrpc: '2.0',
        id,
        ...(result ? { result } : { error: { code: -32601, message: 'Method not found' } })
      })
    )
  })
  const listening = once(server, 'listening')
  server.listen(0, '127.0.0.1')
  await listening
  try {
    const addr = server.address()
    if (!addr || typeof addr === 'string') {
      throw new Error('The fixture did not bind to loopback')
    }
    await waitForSessionReady(page)
    await electronApp.evaluate(({ safeStorage }) => {
      // The isolated CI profile has only synthetic credentials and no running keyring.
      if (process.platform === 'linux') {
        safeStorage.setUsePlainTextEncryption(true)
      }
    })
    const userDataDir = await electronApp.evaluate(({ app }) => app.getPath('userData'))
    const added = await page.evaluate(
      async ({ url, credential }) =>
        window.api.runtime.call({
          method: 'mcpServers.add',
          params: {
            config: {
              name: 'bridge-fixture',
              transport: 'http',
              url,
              headers: [{ key: 'X-Test-Auth', value: credential }]
            }
          }
        }),
      { url: `http://127.0.0.1:${addr.port}/mcp`, credential }
    )
    if (!added.ok) {
      throw new Error(`Could not save the fixture server: ${added.error.code}`)
    }
    const result = added.result
    if (
      !result ||
      typeof result !== 'object' ||
      !('server' in result) ||
      !result.server ||
      typeof result.server !== 'object' ||
      !('id' in result.server) ||
      typeof result.server.id !== 'string'
    ) {
      throw new Error('The host did not return the saved server ID')
    }
    const args = [
      join(process.cwd(), 'out', 'cli', 'index.js'),
      'mcp',
      'connect',
      result.server.id,
      '--agent',
      'claude',
      '--outside-workspace'
    ]
    const open = () => {
      const client = new Client({ name: 'bridge-check', version: '1' })
      const stdio = new StdioClientTransport({
        command: process.execPath,
        args,
        env: { QUIRKY_USER_DATA_PATH: userDataDir, QUIRKY_DEV_CLI_INVOCATION: '1' },
        stderr: 'pipe'
      })
      return { client, stdio }
    }
    const live = open()
    try {
      await live.client.connect(live.stdio)
      expect((await live.client.listTools()).tools.map(({ name }) => name)).toEqual(['ping'])
      expect(await live.client.callTool({ name: 'ping', arguments: {} })).toMatchObject({
        content: [{ type: 'text', text: 'authenticated pong' }]
      })
    } finally {
      await live.client.close()
    }

    accepting = false
    const refused = open()
    let stderr = ''
    refused.stdio.stderr?.on('data', (chunk) => {
      stderr += String(chunk)
    })
    try {
      const error = await refused.client.connect(refused.stdio).then(
        () => null,
        (failure: unknown) => String(failure)
      )
      expect(error).toContain('Check the server address and authentication.')
      expect(error?.includes(credential) || stderr.includes(credential)).toBe(false)
      expect(error?.includes(failureBody) || stderr.includes(failureBody)).toBe(false)
    } finally {
      await refused.client.close()
    }
    const stored = await readFile(join(userDataDir, 'mcp-servers', 'servers.json'), 'utf8')
    expect(stored.includes(credential)).toBe(false)
  } finally {
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
  }
})
