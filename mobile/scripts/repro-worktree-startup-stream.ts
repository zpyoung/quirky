/**
 * Captures the mobile WebSocket stream during worktree startup.
 *
 * Usage:
 *   pnpm exec tsx mobile/scripts/repro-worktree-startup-stream.ts <repoSelector> <worktreeName> [startupCommand]
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { openE2eeReproSession, type RpcResponse } from './mobile-e2ee-repro-session'
import {
  saveStartupCaptures,
  summarizeStartupCapture,
  type StartupTerminalCapture
} from './repro-worktree-startup-output'

const WS_URL = process.env.QUIRKY_MOBILE_WS_URL ?? 'ws://127.0.0.1:6768'
const USER_DATA =
  process.env.QUIRKY_USER_DATA ?? `${process.env.HOME}/Library/Application Support/quirky-dev`
const repoSelector = process.argv[2]
const worktreeName = process.argv[3]
const startupCommand = process.argv[4] || 'claude'

type TerminalInfo = {
  handle: string
  title: string | null
}

if (!repoSelector || !worktreeName) {
  console.error(
    'Usage: pnpm exec tsx mobile/scripts/repro-worktree-startup-stream.ts <repoSelector> <worktreeName> [startupCommand]'
  )
  process.exit(1)
}

function readJson<T>(path: string): T {
  if (!existsSync(path)) {
    throw new Error(`Missing ${path}`)
  }
  return JSON.parse(readFileSync(path, 'utf8')) as T
}

const devices = readJson<Array<{ token: string }>>(join(USER_DATA, 'quirky-devices.json'))
const token = devices[0]?.token
const keypair = readJson<{ publicKeyB64: string }>(join(USER_DATA, 'quirky-e2ee-keypair.json'))

if (!token || !keypair.publicKeyB64) {
  throw new Error(`Missing mobile token or E2EE public key in ${USER_DATA}`)
}

const streamListeners = new Map<string, (result: Record<string, unknown>) => void>()

function formatError(response: RpcResponse): string {
  return JSON.stringify(response.error ?? response.result ?? response).slice(0, 1000)
}

async function waitForTerminals(worktreeId: string): Promise<TerminalInfo[]> {
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    const response = await send('terminal.list', { worktree: worktreeId })
    if (!response.ok) {
      throw new Error(`terminal.list failed: ${formatError(response)}`)
    }
    const terminals = (response.result?.terminals ?? []) as Array<{
      handle?: string
      title?: string | null
    }>
    const handles = terminals
      .filter((terminal): terminal is { handle: string; title?: string | null } =>
        Boolean(terminal.handle)
      )
      .map((terminal) => ({ handle: terminal.handle, title: terminal.title ?? null }))
    if (handles.length > 0) {
      return handles
    }
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  throw new Error('Timed out waiting for startup terminals')
}

async function subscribe(capture: StartupTerminalCapture): Promise<void> {
  const id = nextId()
  streamListeners.set(id, (result) => {
    if (result.type === 'scrollback') {
      capture.scrollback = result
      return
    }
    if (result.type === 'data' && typeof result.chunk === 'string') {
      capture.chunks.push(result.chunk)
    }
  })
  sendRaw({
    id,
    deviceToken: token,
    method: 'terminal.subscribe',
    params: { terminal: capture.handle }
  })
}

async function run(): Promise<void> {
  await handshake()

  const created = await send(
    'worktree.create',
    { repo: repoSelector, name: worktreeName, startupCommand },
    120_000
  )
  if (!created.ok) {
    throw new Error(`worktree.create failed: ${formatError(created)}`)
  }
  const worktree = created.result?.worktree as { id?: string; path?: string } | undefined
  if (!worktree?.id) {
    throw new Error(`worktree.create returned no worktree id: ${formatError(created)}`)
  }

  console.log(`worktree: ${worktree.id}`)
  const terminals = await waitForTerminals(worktree.id)
  console.log(`terminals: ${terminals.map((terminal) => terminal.handle).join(', ')}`)
  const captures = terminals.map((terminal) => ({
    handle: terminal.handle,
    title: terminal.title,
    scrollback: null,
    chunks: []
  }))
  for (const capture of captures) {
    await subscribe(capture)
  }

  await new Promise((resolve) => setTimeout(resolve, 15_000))
  for (const capture of captures) {
    await send('terminal.unsubscribe', { subscriptionId: capture.handle }).catch(() => null)
  }
  const dir = saveStartupCaptures(captures, worktreeName)
  console.table(captures.map(summarizeStartupCapture))
  console.log(`saved: ${dir}`)
}

const { ws, pending, nextId, decrypt, sendRaw, send, handshake } = openE2eeReproSession({
  url: WS_URL,
  token,
  serverPublicKeyB64: keypair.publicKeyB64,
  idPrefix: 'startup-repro',
  requestTimeoutMs: 30_000,
  run
})

ws.on('message', (data) => {
  const raw = data.toString()
  if (raw.startsWith('{')) {
    return
  }
  const plaintext = decrypt(raw)
  if (!plaintext) {
    return
  }

  const response = JSON.parse(plaintext) as RpcResponse
  const result = response.result
  const streamListener = streamListeners.get(response.id)
  if (streamListener && response.ok && (response.streaming || result?.type)) {
    streamListener(result ?? {})
    return
  }

  const request = pending.get(response.id)
  if (!request || request.method === 'terminal.subscribe') {
    return
  }
  pending.delete(response.id)
  request.resolve(response)
})

ws.on('error', (error) => {
  console.error(`WebSocket error: ${error.message}`)
  process.exit(1)
})
