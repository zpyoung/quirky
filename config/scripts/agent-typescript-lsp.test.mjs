import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createDiagnosticsBridge,
  createLspMessageReader,
  encodeLspMessage
} from './agent-typescript-lsp.mjs'
import { createServerSession } from './agent-typescript-server-session.mjs'

const repoRoot = fileURLToPath(new URL('../..', import.meta.url))
const uri = 'file:///repo/src/a.ts'

function harness(clientCapabilities) {
  const client = []
  const server = []
  const timers = new Map()
  let nextTimer = 0
  const bridge = createDiagnosticsBridge({
    toClient: (message) => client.push(message),
    toServer: (message) => server.push(message),
    setTimer: (run) => {
      timers.set(++nextTimer, run)
      return nextTimer
    },
    clearTimer: (id) => timers.delete(id)
  })
  bridge.fromClient({
    jsonrpc: '2.0',
    id: 0,
    method: 'initialize',
    params: { capabilities: clientCapabilities }
  })
  const flush = () => {
    const pending = [...timers.values()]
    timers.clear()
    pending.forEach((run) => run())
  }
  const pulls = () => server.filter((message) => message.method === 'textDocument/diagnostic')
  const pushes = () =>
    client.filter((message) => message.method === 'textDocument/publishDiagnostics')
  return { bridge, client, server, flush, pulls, pushes }
}

const edit = (version) => ({
  jsonrpc: '2.0',
  method: 'textDocument/didChange',
  params: { textDocument: { uri, version }, contentChanges: [{ text: `v${version}` }] }
})
const report = (id, message) => ({
  jsonrpc: '2.0',
  id,
  result: { kind: 'full', items: [{ message }] }
})

describe('agent TypeScript LSP diagnostics bridge', () => {
  it('pushes pulled diagnostics to a push-only client and drops results an edit outdated', () => {
    const { bridge, server, flush, pulls, pushes } = harness({ textDocument: {} })
    expect(server[0].params.capabilities.textDocument.diagnostic).toBeDefined()

    bridge.fromClient({
      jsonrpc: '2.0',
      method: 'textDocument/didOpen',
      params: { textDocument: { uri, version: 1, languageId: 'typescript', text: 'v1' } }
    })
    bridge.fromClient(edit(2))
    flush()
    expect(pulls()).toHaveLength(1)
    const outdated = pulls()[0].id

    bridge.fromClient(edit(3))
    bridge.fromServer(report(outdated, 'stale'))
    expect(pushes()).toEqual([])

    flush()
    bridge.fromServer(report(pulls()[1].id, 'fresh'))
    expect(pushes()).toEqual([
      {
        jsonrpc: '2.0',
        method: 'textDocument/publishDiagnostics',
        params: { uri, version: 3, diagnostics: [{ message: 'fresh' }] }
      }
    ])
  })

  it("keeps the server's own pushes from clearing an open document's pulled diagnostics", () => {
    const { bridge, flush, pulls, pushes } = harness({})
    bridge.fromClient(edit(1))
    flush()
    bridge.fromServer(report(pulls()[0].id, 'error'))
    const serverPush = (pushedUri) => ({
      jsonrpc: '2.0',
      method: 'textDocument/publishDiagnostics',
      params: { uri: pushedUri, diagnostics: [] }
    })
    bridge.fromServer(serverPush(uri))
    bridge.fromServer(serverPush('file:///repo/tsconfig.json'))
    expect(pushes().map((message) => message.params)).toEqual([
      { uri, version: 1, diagnostics: [{ message: 'error' }] },
      { uri: 'file:///repo/tsconfig.json', diagnostics: [] }
    ])
  })

  it('re-pulls open documents when the server asks for a refresh', () => {
    const { bridge, client, server, flush, pulls } = harness({})
    bridge.fromClient(edit(1))
    flush()
    bridge.fromServer({ jsonrpc: '2.0', id: 'srv-1', method: 'workspace/diagnostic/refresh' })
    flush()
    expect(pulls()).toHaveLength(2)
    expect(server).toContainEqual({ jsonrpc: '2.0', id: 'srv-1', result: null })
    expect(client.some((message) => message.method === 'workspace/diagnostic/refresh')).toBe(false)
  })

  it('stays out of the way of a client that pulls diagnostics itself', () => {
    const capabilities = { textDocument: { diagnostic: {} } }
    const { bridge, client, server, flush, pulls } = harness(capabilities)
    expect(server[0].params.capabilities).toBe(capabilities)
    bridge.fromClient(edit(1))
    flush()
    expect(pulls()).toEqual([])
    bridge.fromServer({ jsonrpc: '2.0', id: 'srv-1', method: 'workspace/diagnostic/refresh' })
    expect(client.at(-1).method).toBe('workspace/diagnostic/refresh')
  })

  it('reassembles messages split across and packed into stdio chunks', () => {
    const received = []
    const read = createLspMessageReader((message) => received.push(message))
    const frames = Buffer.concat([
      encodeLspMessage({ id: 1, text: 'héllo' }),
      encodeLspMessage({ id: 2 })
    ])
    read(frames.subarray(0, 7))
    read(frames.subarray(7, 30))
    read(frames.subarray(30))
    expect(received).toEqual([{ id: 1, text: 'héllo' }, { id: 2 }])
  })

  it('is the server the opt-in Claude Code plugin launches', () => {
    const plugin = JSON.parse(
      readFileSync(join(repoRoot, 'config/agent-plugins/quirky-typescript/.lsp.json'), 'utf8')
    )
    const script = 'config/scripts/agent-typescript-lsp.mjs'
    expect(existsSync(join(repoRoot, script))).toBe(true)
    expect(plugin['quirky-typescript'].args).toEqual([`\${CLAUDE_PROJECT_DIR}/${script}`])
  })
})

describe('agent TypeScript LSP idle session', () => {
  afterEach(() => vi.useRealTimers())

  function idleSession() {
    vi.useFakeTimers()
    const servers = []
    const toClient = vi.fn()
    const onEnd = vi.fn()
    const session = createServerSession({
      idleMs: 100,
      startServer: ({ onMessage, onExit }) => {
        const messages = []
        servers.push({ messages, reply: onMessage, exit: onExit })
        return {
          write: (message) => messages.push(message),
          end: () => onExit(0, null),
          kill: (signal) => onExit(null, signal)
        }
      },
      toClient,
      onEnd
    })
    const send = (method, params, id) => session.fromClient({ jsonrpc: '2.0', method, params, id })
    send('initialize', { initializationOptions: { preferences: { quotePreference: 'single' } } }, 1)
    servers[0].reply({ jsonrpc: '2.0', id: 1, result: { capabilities: {} } })
    send('initialized', {})
    return { servers, toClient, onEnd, send }
  }

  function finishIdleStop(server) {
    vi.advanceTimersByTime(100)
    const shutdown = server.messages.at(-1)
    expect(shutdown.method).toBe('shutdown')
    server.reply({ jsonrpc: '2.0', id: shutdown.id, result: null })
    expect(server.messages.at(-1).method).toBe('exit')
    server.exit(0, null)
  }

  it('replays unsaved UTF-16 ranged edits before sending the request that woke the server', () => {
    const { servers, toClient, send } = idleSession()
    send('textDocument/didOpen', {
      textDocument: { uri, languageId: 'typescript', version: 1, text: 'a😀\r\nold' }
    })
    send('textDocument/didChange', {
      textDocument: { uri, version: 2 },
      contentChanges: [
        {
          range: { start: { line: 0, character: 1 }, end: { line: 1, character: 1 } },
          text: 'n'
        }
      ]
    })
    finishIdleStop(servers[0])

    send('textDocument/hover', { textDocument: { uri }, position: { line: 0, character: 0 } }, 2)
    const restarted = servers[1]
    expect(restarted.messages.map(({ method }) => method)).toEqual(['initialize'])
    restarted.reply({ jsonrpc: '2.0', id: restarted.messages[0].id, result: { capabilities: {} } })
    expect(restarted.messages.map(({ method }) => method)).toEqual([
      'initialize',
      'initialized',
      'textDocument/didOpen',
      'textDocument/hover'
    ])
    expect(restarted.messages[2].params.textDocument).toEqual({
      uri,
      languageId: 'typescript',
      version: 2,
      text: 'anld'
    })
    const hover = { jsonrpc: '2.0', id: 2, result: { contents: 'anld' } }
    restarted.reply(hover)
    expect(toClient).toHaveBeenLastCalledWith(hover)
  })

  it('acknowledges client shutdown and exits without waking an idle server', () => {
    const { servers, toClient, onEnd, send } = idleSession()
    finishIdleStop(servers[0])
    send('shutdown', undefined, 2)
    send('exit')
    expect(toClient).toHaveBeenLastCalledWith({ jsonrpc: '2.0', id: 2, result: null })
    expect(onEnd).toHaveBeenCalledWith(0)
    expect(servers).toHaveLength(1)
  })
})
