import { PassThrough } from 'node:stream'
import { createInterface } from 'node:readline'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { afterEach, expect, it, vi } from 'vitest'
import type { McpServerConnection } from '../../shared/mcp-servers/mcp-servers'
import { RuntimeClient } from '../runtime-client'
import { runMcpConnect } from './mcp-connect'

const URL_AT_LAUNCH = 'https://mcp.example.test/mcp'

function signedIn(token: string, url = URL_AT_LAUNCH): McpServerConnection {
  return { on: true, url, headers: { Authorization: `Bearer ${token}` } }
}

function hostAnswer(result: McpServerConnection) {
  return { id: 'connect', ok: true as const, result, _meta: { runtimeId: 'fixture-runtime' } }
}

/**
 * Runs the bridge between an agent on stdio and an MCP server that accepts one access token. The
 * host gives the `launch` token first, and `renewed` once the server has refused `refusals` requests.
 */
function openBridge(renewed: McpServerConnection, refusals: number) {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  // SAFETY: the bridge uses only the stream events and pause of stdin.
  vi.spyOn(process, 'stdin', 'get').mockReturnValue(stdin as unknown as typeof process.stdin)
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => stdout.write(chunk))
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
  const replies = createInterface({ input: stdout })[Symbol.asyncIterator]()

  const server = { accepts: 'launch', requests: Array.of<string>() }
  let refusedCount = 0
  let allRefused = (): void => {}
  const refused = new Promise<void>((resolve) => {
    allRefused = resolve
  })
  vi.stubGlobal('fetch', async (url: string | URL, init?: RequestInit) => {
    const authorization = new Headers(init?.headers).get('authorization')
    server.requests.push(`${String(url)} ${authorization}`)
    if (authorization !== `Bearer ${server.accepts}`) {
      refusedCount += 1
      if (refusedCount === refusals) {
        allRefused()
      }
      return new Response('expired', { status: 401 })
    }
    const { id } = JSON.parse(String(init?.body))
    return Response.json({ jsonrpc: '2.0', id, result: {} })
  })

  const client = new RuntimeClient(undefined, undefined, null, null)
  const connect = vi
    .spyOn(client, 'call')
    .mockResolvedValueOnce(hostAnswer(signedIn('launch')))
    .mockReturnValueOnce(refused.then(() => nextTurn(hostAnswer(renewed))))
  const running = runMcpConnect(client, {
    id: 'server-1',
    agent: 'claude',
    workspaceId: null,
    cwd: '/'
  })
  return {
    server,
    connect,
    async ask(...ids: number[]): Promise<unknown[]> {
      stdin.write(
        ids
          .map((id) => `${JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/list' })}\n`)
          .join('')
      )
      const answers: unknown[] = []
      for (const _ of ids) {
        answers.push(JSON.parse(String((await replies.next()).value)))
      }
      return answers
    },
    async close(): Promise<void> {
      stdin.end()
      await running
    }
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('carries on with one renewed sign-in when the access token expires under parallel requests', async () => {
  const bridge = openBridge(signedIn('renewed'), 2)
  expect(await bridge.ask(1)).toEqual([{ jsonrpc: '2.0', id: 1, result: {} }])

  bridge.server.accepts = 'renewed'
  const answers = await bridge.ask(2, 3)
  expect(answers).toHaveLength(2)
  expect(answers).toEqual(
    expect.arrayContaining([
      { jsonrpc: '2.0', id: 2, result: {} },
      { jsonrpc: '2.0', id: 3, result: {} }
    ])
  )
  expect(await bridge.ask(4)).toEqual([{ jsonrpc: '2.0', id: 4, result: {} }])
  expect(bridge.connect).toHaveBeenCalledTimes(2)
  await bridge.close()
})

it.each<[string, McpServerConnection]>([
  ['was switched off', { on: false }],
  ['moved to another address', signedIn('renewed', 'https://other.example.test/mcp')]
])('reports the refusal without a retry when the server %s', async (_change, renewed) => {
  const bridge = openBridge(renewed, 1)
  await bridge.ask(1)

  bridge.server.accepts = 'renewed'
  expect(await bridge.ask(2)).toMatchObject([
    { id: 2, error: { code: -32000, message: expect.stringContaining('authentication') } }
  ])
  expect(bridge.connect).toHaveBeenCalledTimes(2)
  expect(bridge.server.requests).toEqual([
    `${URL_AT_LAUNCH} Bearer launch`,
    `${URL_AT_LAUNCH} Bearer launch`
  ])
  await bridge.close()
})
