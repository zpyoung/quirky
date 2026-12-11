// Starts the repo's TypeScript 7 language server for coding agents, adapting its pull-only
// diagnostics into pushed publishDiagnostics for clients that only accept pushes.
import { spawnProcess } from '@quirky/process-host'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createServerSession } from './agent-typescript-server-session.mjs'
import { resolveProjectCompilerInfo } from './run-typecheck-projects-in-parallel.mjs'
import { resolveTsrsLauncher, supportsTsrs } from './tsrs-typecheck-compiler.mjs'

const PULL_DEBOUNCE_MS = 100
const BRIDGE_ID_PREFIX = 'quirky-diagnostics-'

export function resolveTypescriptLanguageServer({
  root,
  env = process.env,
  platform = process.platform,
  arch = process.arch
}) {
  const requested = env.QUIRKY_TYPESCRIPT_LSP ?? 'auto'
  if (!['auto', 'tsrs', 'tsc'].includes(requested)) {
    throw new Error('QUIRKY_TYPESCRIPT_LSP must be auto, tsrs, or tsc')
  }
  // tsrs answers first diagnostics in about a third of the time and memory on supported hosts.
  const server = requested === 'auto' ? (supportsTsrs(platform, arch) ? 'tsrs' : 'tsc') : requested
  const launcher =
    server === 'tsrs'
      ? resolveTsrsLauncher(root).launcher
      : resolveProjectCompilerInfo('tsconfig.json', root).program
  return { server, program: process.execPath, args: [launcher, '--lsp', '--stdio'], cwd: root }
}

export function createLspMessageReader(onMessage) {
  let pending = Buffer.alloc(0)
  return (chunk) => {
    pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk])
    for (;;) {
      const headerEnd = pending.indexOf('\r\n\r\n')
      if (headerEnd === -1) {
        return
      }
      const length = /content-length:\s*(\d+)/i.exec(pending.subarray(0, headerEnd).toString())
      if (!length) {
        throw new Error('LSP message is missing Content-Length')
      }
      const bodyStart = headerEnd + 4
      const bodyEnd = bodyStart + Number(length[1])
      if (pending.length < bodyEnd) {
        return
      }
      const body = pending.subarray(bodyStart, bodyEnd).toString('utf8')
      pending = pending.subarray(bodyEnd)
      onMessage(JSON.parse(body))
    }
  }
}

export function encodeLspMessage(message) {
  const body = Buffer.from(JSON.stringify(message), 'utf8')
  return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body])
}

/**
 * Sits between an agent client and the server. When the client did not advertise pull
 * diagnostics, it pulls after each open/change/save and on server refresh, then pushes.
 */
export function createDiagnosticsBridge({
  toClient,
  toServer,
  debounceMs = PULL_DEBOUNCE_MS,
  setTimer = setTimeout,
  clearTimer = clearTimeout
}) {
  let bridging = false
  let nextId = 0
  const versions = new Map()
  const timers = new Map()
  const inFlight = new Map()

  const pull = (uri) => {
    timers.delete(uri)
    if (!versions.has(uri)) {
      return
    }
    const id = `${BRIDGE_ID_PREFIX}${++nextId}`
    inFlight.set(id, { uri, version: versions.get(uri) })
    toServer({
      jsonrpc: '2.0',
      id,
      method: 'textDocument/diagnostic',
      params: { textDocument: { uri } }
    })
  }
  const schedule = (uri) => {
    clearTimer(timers.get(uri))
    timers.set(
      uri,
      setTimer(() => pull(uri), debounceMs)
    )
  }
  const refreshOpenDocuments = () => {
    for (const uri of versions.keys()) {
      schedule(uri)
    }
  }

  return {
    refreshOpenDocuments,
    fromClient(message) {
      const { method, params } = message
      if (method === 'initialize') {
        const capabilities = params?.capabilities ?? {}
        bridging = !capabilities.textDocument?.diagnostic
        if (bridging) {
          message = {
            ...message,
            params: {
              ...params,
              capabilities: {
                ...capabilities,
                textDocument: {
                  ...capabilities.textDocument,
                  diagnostic: { dynamicRegistration: false, relatedDocumentSupport: false }
                },
                workspace: { ...capabilities.workspace, diagnostics: { refreshSupport: true } }
              }
            }
          }
        }
      }
      toServer(message)
      if (!bridging) {
        return
      }
      const uri = params?.textDocument?.uri
      if (method === 'textDocument/didOpen' || method === 'textDocument/didChange') {
        versions.set(uri, params.textDocument.version ?? null)
        schedule(uri)
      } else if (method === 'textDocument/didSave') {
        schedule(uri)
      } else if (method === 'textDocument/didClose') {
        versions.delete(uri)
        clearTimer(timers.get(uri))
        timers.delete(uri)
        toClient({
          jsonrpc: '2.0',
          method: 'textDocument/publishDiagnostics',
          params: { uri, diagnostics: [] }
        })
      } else if (method === 'exit') {
        for (const timer of timers.values()) {
          clearTimer(timer)
        }
        timers.clear()
      }
    },
    fromServer(message) {
      if (typeof message.id === 'string' && inFlight.has(message.id)) {
        const { uri, version } = inFlight.get(message.id)
        inFlight.delete(message.id)
        // A newer edit already scheduled its own pull; publishing this one would flash stale errors.
        if (message.result?.kind === 'full' && versions.get(uri) === version) {
          toClient({
            jsonrpc: '2.0',
            method: 'textDocument/publishDiagnostics',
            params: {
              uri,
              ...(typeof version === 'number' ? { version } : {}),
              diagnostics: message.result.items
            }
          })
        }
        return
      }
      // tsrs also pushes an empty set for open documents, which would wipe the pulled diagnostics.
      if (
        bridging &&
        message.method === 'textDocument/publishDiagnostics' &&
        versions.has(message.params?.uri)
      ) {
        return
      }
      if (bridging && message.method === 'workspace/diagnostic/refresh') {
        toServer({ jsonrpc: '2.0', id: message.id, result: null })
        refreshOpenDocuments()
        return
      }
      toClient(message)
    }
  }
}

function runLanguageServer() {
  const root = process.env.CLAUDE_PROJECT_DIR || fileURLToPath(new URL('../..', import.meta.url))
  const idleMs = Number(process.env.QUIRKY_TYPESCRIPT_LSP_IDLE_MINUTES ?? 10) * 60_000
  if (!Number.isFinite(idleMs) || idleMs < 0 || idleMs > 2_147_483_647) {
    throw new Error('QUIRKY_TYPESCRIPT_LSP_IDLE_MINUTES is outside the supported timeout range')
  }
  const bridge = createDiagnosticsBridge({
    toClient: (message) => process.stdout.write(encodeLspMessage(message)),
    toServer: (message) => session.fromClient(message)
  })
  const session = createServerSession({
    idleMs: idleMs === 0 ? Infinity : idleMs,
    isBackgroundRequest: (message) =>
      typeof message.id === 'string' && message.id.startsWith(BRIDGE_ID_PREFIX),
    onRestarted: bridge.refreshOpenDocuments,
    startServer: ({ onMessage, onExit }) => {
      const child = spawnProcess({
        ...resolveTypescriptLanguageServer({ root }),
        stdio: ['pipe', 'pipe', 'inherit']
      })
      child.stdout.on('data', createLspMessageReader(onMessage))
      child.stdin.on('error', (error) => {
        if (error.code !== 'EPIPE') {
          console.error(`agent-typescript-lsp: ${error.message}`)
          child.kill()
        }
      })
      child.once('error', (error) => console.error(`agent-typescript-lsp: ${error.message}`))
      child.once('close', onExit)
      return {
        write: (message) => child.stdin.write(encodeLspMessage(message)),
        end: () => child.stdin.end(),
        kill: (signal) => child.kill(signal)
      }
    },
    toClient: (message) => bridge.fromServer(message),
    onEnd: (code) => {
      process.exitCode = code
      process.stdin.pause()
    }
  })
  process.stdin.on(
    'data',
    createLspMessageReader((message) => bridge.fromClient(message))
  )
  process.stdin.on('end', () => session.close())
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(signal, () => session.kill(signal))
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runLanguageServer()
}
