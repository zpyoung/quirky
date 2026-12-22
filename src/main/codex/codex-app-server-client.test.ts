import type { ChildProcess, spawn } from 'node:child_process'
import { afterEach, describe, expect, it, vi, type TestContext } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { collectListedHooks } from './codex-app-server-client'
import { killCodexAppServerProcessTree } from './codex-app-server-process-tree-kill'
import {
  PROVIDER_SIGTERM_GRACE_MS,
  PROVIDER_SUPERVISOR_MAX_STOP_MS
} from '../provider-process/provider-process-supervisor'
import {
  CodexAppServerTimeoutError,
  CodexAppServerUnsupportedError,
  isCodexAppServerUnsupportedError,
  runCodexAppServerSession,
  type CodexAppServerInvocation
} from './codex-app-server-session'

// The orphan guard's process reads add timers of their own; the timer audit below is the session's.
vi.mock('../provider-process/provider-group-orphan-guard', () => ({
  guardSupervisedProviderGroup: () => false
}))

// Stub codex app-server speaking the same JSONL protocol: initialize →
// initialized → hooks/list. Scenario-driven via STUB_CONFIG so each test
// controls listings, errors, and hangs.
const STUB_SERVER_SOURCE = `
const config = JSON.parse(process.env.STUB_CONFIG)
// A wedged server ignores SIGTERM and its stdin end, so only SIGKILL ends it.
if (config.scenario === 'wedged') {
  process.on('SIGTERM', () => {})
  setInterval(() => {}, 60000)
}
require('node:fs').writeFileSync(config.pidFile, String(process.pid))
let buffer = ''
function send(message) {
  const serialized = Buffer.from(JSON.stringify(message) + '\\n')
  if (config.scenario === 'split-unicode') {
    const marker = Buffer.from('é')
    const markerIndex = serialized.indexOf(marker)
    if (markerIndex !== -1) {
      process.stdout.write(serialized.subarray(0, markerIndex + 1))
      setTimeout(() => process.stdout.write(serialized.subarray(markerIndex + 1)), 5)
      return
    }
  }
  process.stdout.write(serialized)
}
function listing() {
  return { data: [{ cwd: config.cwd, hooks: config.hookKeys.map(key => ({ key })), warnings: [], errors: [] }] }
}
if (config.scenario === 'no-subcommand') {
  process.stderr.write("error: unrecognized subcommand 'app-server'\\n")
  process.exit(2)
}
if (config.scenario === 'transient-stderr') {
  process.stderr.write('config loader: unexpected argument in value\\n')
  process.exit(1)
}
if (config.scenario === 'silent-exit-0') process.exit(0)
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let index
  while ((index = buffer.indexOf('\\n')) !== -1) {
    const line = buffer.slice(0, index).trim()
    buffer = buffer.slice(index + 1)
    if (!line) continue
    const message = JSON.parse(line)
    if (message.method === 'initialize') {
      send({ id: message.id, result: { userAgent: 'stub/0.0.0' } })
      continue
    }
    if (message.method === 'initialized') continue
    if (config.scenario === 'hang' || config.scenario === 'wedged') continue
    if (message.method === 'hooks/list') {
      if (config.scenario === 'unknown-method') {
        send({ id: message.id, error: { code: -32601, message: 'Method not found' } })
        continue
      }
      send({ id: message.id, result: listing() })
      continue
    }
  }
})
process.stdin.on('end', () => { if (config.scenario !== 'wedged') process.exit(0) })
`

let tempRoots: string[] = []

afterEach(() => {
  vi.restoreAllMocks()
  for (const root of tempRoots) {
    rmSync(root, { recursive: true, force: true })
  }
  tempRoots = []
})

type StubRequest = { invocation: CodexAppServerInvocation; cwd: string }

function createStubRequest(
  options: { scenario: string; hookKeys?: string[]; timeoutMs?: number },
  onTestFinished?: TestContext['onTestFinished']
): { request: StubRequest; pidFile: string } {
  const root = mkdtempSync(join(tmpdir(), 'quirky-codex-stub-'))
  if (onTestFinished) {
    onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  } else {
    tempRoots.push(root)
  }
  const stubPath = join(root, 'stub-app-server.cjs')
  writeFileSync(stubPath, STUB_SERVER_SOURCE)
  const pidFile = join(root, 'app-server.pid')
  return {
    pidFile,
    request: {
      invocation: {
        command: process.execPath,
        cliPath: null,
        args: [stubPath],
        env: {
          STUB_CONFIG: JSON.stringify({
            scenario: options.scenario,
            hookKeys: options.hookKeys ?? [],
            cwd: root,
            pidFile
          })
        },
        timeoutMs: options.timeoutMs ?? 10_000
      },
      cwd: root
    }
  }
}

function listHooks({ invocation, cwd }: StubRequest): Promise<unknown> {
  return runCodexAppServerSession(invocation, (rpc) => rpc.request('hooks/list', { cwds: [cwd] }))
}

// The deadline starts at spawn and the stub writes its pid only once it runs; on a loaded host the
// supervisor and stub have taken over 2 s to start, so a shorter deadline can stop it first.
const STUB_START_DEADLINE_MS = 8_000

describe('killCodexAppServerProcessTree', () => {
  it('kills the launcher descendants before the direct process', () => {
    const child = {
      pid: 1234,
      kill: vi.fn(() => true) as ChildProcess['kill']
    }
    const descendants = { unref: vi.fn(), on: vi.fn() }
    const spawnImpl = vi.fn(() => descendants) as unknown as typeof spawn

    killCodexAppServerProcessTree(child, { platform: 'linux', spawnImpl })

    expect(spawnImpl).toHaveBeenCalledWith('pkill', ['-KILL', '-P', '1234'], { stdio: 'ignore' })
    // A missing pkill arrives as an async 'error' event; unhandled, it would
    // take down the main process.
    expect(descendants.on).toHaveBeenCalledWith('error', expect.any(Function))
    expect(descendants.unref).toHaveBeenCalledOnce()
    expect(child.kill).toHaveBeenCalledWith('SIGKILL')
  })
})

describe('runCodexAppServerSession against a stub app-server', () => {
  it('decodes JSONL when a non-ASCII hook path is split across stdout chunks', async () => {
    const keys = ['/home/José/.codex/hooks.json:session_start:0:0']
    const { request } = createStubRequest({ scenario: 'split-unicode', hookKeys: keys })

    const listed = collectListedHooks(await listHooks(request))

    expect(listed.map((hook) => hook.key)).toEqual(keys)
  })

  it('throws the unsupported error class for unknown JSON-RPC methods', async () => {
    const { request } = createStubRequest({ scenario: 'unknown-method' })

    await expect(listHooks(request)).rejects.toBeInstanceOf(CodexAppServerUnsupportedError)
  })

  it('throws the unsupported error class when the CLI lacks the app-server subcommand', async () => {
    const { request } = createStubRequest({ scenario: 'no-subcommand' })

    const error = await listHooks(request).catch((caught: unknown) => caught)
    expect(isCodexAppServerUnsupportedError(error)).toBe(true)
  })

  it('does not classify unrelated stderr as a missing app-server capability', async () => {
    const { request } = createStubRequest({ scenario: 'transient-stderr' })

    const error = await listHooks(request).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(Error)
    expect(isCodexAppServerUnsupportedError(error)).toBe(false)
  })

  it('treats a silent exit zero before initialize as transient', async () => {
    const { request } = createStubRequest({ scenario: 'silent-exit-0' })

    const error = await listHooks(request).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(Error)
    expect(isCodexAppServerUnsupportedError(error)).toBe(false)
  })

  it.concurrent('kills a hung server at the session deadline', async (context) => {
    const { expect, onTestFinished } = context
    const { request, pidFile } = createStubRequest(
      { scenario: 'hang', timeoutMs: STUB_START_DEADLINE_MS },
      onTestFinished
    )

    const startedAt = Date.now()
    await expect(listHooks(request)).rejects.toBeInstanceOf(CodexAppServerTimeoutError)
    // Why: this stub exits on its stdin end and on SIGTERM, so the reap adds no grace on top of
    // the deadline; a server that ignores both is the case below.
    expect(Date.now() - startedAt - STUB_START_DEADLINE_MS).toBeLessThan(2_000)
    const childPid = Number(readFileSync(pidFile, 'utf8'))
    expect(() => process.kill(childPid, 0)).toThrow()
  })

  it.concurrent('stops a server that ignores its stdin end and SIGTERM after the SIGTERM grace', async ({
    expect,
    onTestFinished
  }) => {
    const { request, pidFile } = createStubRequest(
      { scenario: 'wedged', timeoutMs: STUB_START_DEADLINE_MS },
      onTestFinished
    )

    const startedAt = Date.now()
    await expect(listHooks(request)).rejects.toBeInstanceOf(CodexAppServerTimeoutError)
    // The supervisor SIGTERMs its group at the deadline and SIGKILLs it after the grace.
    const pastDeadline = Date.now() - startedAt - STUB_START_DEADLINE_MS
    expect(pastDeadline).toBeGreaterThanOrEqual(PROVIDER_SIGTERM_GRACE_MS - 100)
    expect(pastDeadline).toBeLessThan(PROVIDER_SUPERVISOR_MAX_STOP_MS + 1_000)
    const childPid = Number(readFileSync(pidFile, 'utf8'))
    expect(() => process.kill(childPid, 0)).toThrow()
  })

  it.concurrent('bounds a callback that stalls between RPC requests', async (context) => {
    const { expect, onTestFinished } = context
    const { request, pidFile } = createStubRequest(
      { scenario: 'happy', timeoutMs: STUB_START_DEADLINE_MS },
      onTestFinished
    )

    const startedAt = Date.now()
    await expect(
      runCodexAppServerSession(request.invocation, async () => new Promise<never>(() => {}))
    ).rejects.toBeInstanceOf(CodexAppServerTimeoutError)
    expect(Date.now() - startedAt - STUB_START_DEADLINE_MS).toBeLessThan(2_000)
    const childPid = Number(readFileSync(pidFile, 'utf8'))
    expect(() => process.kill(childPid, 0)).toThrow()
  })

  it('surfaces spawn failures as regular errors, not capability signals', async () => {
    const request: StubRequest = {
      invocation: {
        command: join(tmpdir(), 'quirky-codex-missing-binary-does-not-exist'),
        cliPath: null,
        args: [],
        timeoutMs: 2_000
      },
      cwd: tmpdir()
    }
    const error = await listHooks(request).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(Error)
    expect(isCodexAppServerUnsupportedError(error)).toBe(false)
  })
})
