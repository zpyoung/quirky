// `quirky mcp connect <id>`: what an agent's MCP config runs for a host server with saved values.
// It asks this host's running Quirky for the server as this session gets it and bridges the
// agent's stdio to it. Stdout carries only the MCP protocol; a failure is one line on stderr.
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js'
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js'
import type { McpServerConnection } from '../../shared/mcp-servers/mcp-servers'
import { readQuirkyCliVersion } from '../cli-version'
import type { RuntimeClient } from '../runtime-client'
import { spawnProcess } from '@quirky/process-host'

type ConnectRequest = {
  id: string
  agent: string
  workspaceId: string | null
  cwd: string
  agentFile?: { proof: string; workspaceSeal: string } | null
}

function stdinEnded(): Promise<void> {
  return new Promise((resolve) => {
    process.stdin.once('end', () => resolve())
    process.stdin.once('close', () => resolve())
  })
}

/** A server that's off for this session answers with no tools, so the agent never shows it failing. */
async function serveNoTools(): Promise<void> {
  const { Server } = await import('@modelcontextprotocol/sdk/server/index.js')
  const { StdioServerTransport } = await import('@modelcontextprotocol/sdk/server/stdio.js')
  const server = new Server(
    { name: 'quirky', version: readQuirkyCliVersion() ?? '0.0.0' },
    { capabilities: {} }
  )
  const ended = stdinEnded()
  await server.connect(new StdioServerTransport())
  await ended
  await server.close()
}

function runCommand(
  connection: Extract<McpServerConnection, { command: string }>,
  cwd: string
): Promise<number> {
  const child = spawnProcess({
    program: connection.command,
    args: connection.args,
    cwd,
    env: { ...process.env, ...connection.env },
    stdio: 'inherit',
    timeoutMs: null
  })
  const forward = (signal: NodeJS.Signals) => () => child.kill(signal)
  process.on('SIGTERM', forward('SIGTERM'))
  process.on('SIGINT', forward('SIGINT'))
  return new Promise((resolve) => {
    child.once('error', (error) => {
      process.stderr.write(`quirky mcp connect: ${error.message}\n`)
      resolve(1)
    })
    child.once('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)))
  })
}

/** An HTTP error's text without any URL, which can carry a key the host list keeps sealed. */
function withoutUrls(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.replace(/https?:\/\/\S+/gi, '<server URL>')
}

// HTTP errors can embed the response body; do not relay it even when the SDK calls it a message.
const HTTP_FAILURE = 'The MCP HTTP request failed. Check the server address and authentication.'

function isRequest(message: JSONRPCMessage): message is JSONRPCMessage & {
  id: string | number
  method: string
} {
  return 'method' in message && 'id' in message
}

type HttpConnection = Extract<McpServerConnection, { url: string }>

/**
 * A fetch that asks the host for the server again when its sign-in is refused: the host renews an
 * expired access token, while the agent keeps one bridge for its whole session.
 */
function fetchWithRenewedSignIn(
  connection: HttpConnection,
  reconnect: () => Promise<McpServerConnection>
): FetchLike {
  let authorization = new Headers(connection.headers).get('authorization')
  let renewal: Promise<string | null> | null = null
  const readAuthorization = async (): Promise<string | null> => {
    try {
      const next = await reconnect()
      return next.on && 'url' in next && next.url === connection.url
        ? new Headers(next.headers).get('authorization')
        : null
    } catch {
      return null
    }
  }
  const send = (url: string | URL, init?: RequestInit): Promise<Response> => {
    const headers = new Headers(init?.headers)
    if (authorization !== null) {
      headers.set('authorization', authorization)
    }
    return fetch(url, { ...init, headers })
  }
  return async (url, init) => {
    const sent = authorization
    const response = await send(url, init)
    if (response.status !== 401) {
      return response
    }
    renewal ??= readAuthorization().finally(() => {
      renewal = null
    })
    const renewed = await renewal
    if (renewed === null || renewed === sent) {
      return response
    }
    authorization = renewed
    await response.body?.cancel()
    return send(url, init)
  }
}

async function bridgeHttp(
  connection: HttpConnection,
  reconnect: () => Promise<McpServerConnection>
): Promise<void> {
  const { StdioServerTransport } = await import('@modelcontextprotocol/sdk/server/stdio.js')
  const { StreamableHTTPClientTransport } =
    await import('@modelcontextprotocol/sdk/client/streamableHttp.js')
  const stdio = new StdioServerTransport()
  const http = new StreamableHTTPClientTransport(new URL(connection.url), {
    requestInit: { headers: connection.headers, redirect: 'error' },
    fetch: fetchWithRenewedSignIn(connection, reconnect)
  })
  const ended = stdinEnded()
  http.onmessage = (message) => {
    void stdio.send(message)
  }
  http.onerror = () => {
    process.stderr.write(`quirky mcp connect: ${HTTP_FAILURE}\n`)
  }
  stdio.onmessage = (message) => {
    http.send(message).catch(() => {
      // A request the server never answered would leave the agent waiting forever.
      if (isRequest(message)) {
        void stdio.send({
          jsonrpc: '2.0',
          id: message.id,
          error: { code: -32000, message: HTTP_FAILURE }
        })
      }
    })
  }
  await http.start()
  await stdio.start()
  await ended
  await http.terminateSession().catch(() => {})
  await http.close()
  await stdio.close()
}

async function readConnection(
  client: RuntimeClient,
  request: ConnectRequest
): Promise<McpServerConnection> {
  if (client.isRemote || request.agentFile === null) {
    // Saved values are this host's; a session never reaches them through another one.
    return { on: false }
  }
  const response = await client.call<McpServerConnection>('mcpServers.connect', {
    id: request.id,
    agent: request.agent,
    workspaceId: request.workspaceId,
    ...(request.agentFile ? { agentFile: request.agentFile } : {})
  })
  return response.result
}

export async function runMcpConnect(client: RuntimeClient, request: ConnectRequest): Promise<void> {
  try {
    const connection = await readConnection(client, request)
    if (!connection.on) {
      await serveNoTools()
      return
    }
    if ('command' in connection) {
      process.exitCode = await runCommand(connection, request.cwd)
      return
    }
    try {
      await bridgeHttp(connection, () => readConnection(client, request))
    } catch {
      throw new Error(HTTP_FAILURE)
    }
  } catch (error) {
    // Quirky isn't running or refused: the agent shows this server as failed to start.
    const reason = withoutUrls(error)
    process.stderr.write(`quirky mcp connect: ${reason}\n`)
    process.exitCode = 1
  }
}
