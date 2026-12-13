import { spawn } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import {
  loopbackEndpoint,
  MercuryOwnerProcess,
  MercuryOwnerStartError,
  probeProfileOwner
} from './mercury-owner-process'

const FAKE_GATEWAY = fileURLToPath(
  new URL('./__fixtures__/fake-mercury-gateway.mjs', import.meta.url)
)
const roots: string[] = []
const owners: MercuryOwnerProcess[] = []
const strays: (() => void)[] = []
const decoys: (() => Promise<void>)[] = []

afterEach(async () => {
  strays.splice(0).forEach((kill) => kill())
  await Promise.all(decoys.splice(0).map((close) => close()))
  await Promise.all(owners.splice(0).map((owner) => owner.terminate()))
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

// short root: the control socket path must stay under the platform's sun_path limit
async function rig(mode = 'ok', nested = '') {
  const base = await mkdtemp(join(tmpdir(), 'qm-'))
  roots.push(base)
  const root = join(base, nested)
  await mkdir(root, { recursive: true })
  const binary = join(root, 'hermes-gateway')
  await writeFile(binary, `#!/bin/sh\nexec '${process.execPath}' '${FAKE_GATEWAY}' "$@"\n`)
  await chmod(binary, 0o755)
  const launch = {
    binary,
    dataDir: join(root, 'd'),
    homeDir: join(root, 'h'),
    tmpDir: join(root, 't'),
    startupTimeoutMs: 15_000
  }
  for (const dir of [launch.dataDir, launch.homeDir, launch.tmpDir]) {
    await mkdir(dir, { recursive: true })
  }
  await writeFile(join(launch.dataDir, 'fake-mode'), mode)
  const observed = async (): Promise<{
    argv: string[]
    envNames: string[]
    hostKeyLength: number
    hostKeyInArgv: boolean
    hostKeyInEnv: boolean
    parentLifetime: boolean
    verbs: { verb: string; keyed: boolean }[]
  }> => JSON.parse(await readFile(join(launch.dataDir, 'fake-observed.json'), 'utf8'))
  return { launch, observed }
}

async function startFailure(
  launch: Parameters<typeof MercuryOwnerProcess.start>[0]
): Promise<MercuryOwnerStartError> {
  const outcome = await MercuryOwnerProcess.start(launch).then(
    (owner) => {
      owners.push(owner)
      return null
    },
    (caught: unknown) => caught
  )
  if (!(outcome instanceof MercuryOwnerStartError)) {
    throw new Error(`expected a refused start, got ${String(outcome)}`)
  }
  return outcome
}

function spawnOwner(launch: { binary: string; dataDir: string; homeDir: string }) {
  const child = spawn(
    launch.binary,
    [
      'gateway',
      'run',
      '--data-dir',
      launch.dataDir,
      '--require-execution-policy',
      '--host-key-stdin',
      '--parent-lifetime-stdin'
    ],
    { cwd: launch.homeDir, stdio: 'pipe' }
  )
  child.stderr.resume()
  strays.push(() => child.kill('SIGKILL'))
  const exited = new Promise<number | null>((resolve) =>
    child.once('exit', (code) => resolve(code))
  )
  return { child, exited }
}

/** Starts the fake owner the way another Quirky instance would, without this run's readiness. */
async function startUnverified(launch: { binary: string; dataDir: string; homeDir: string }) {
  const { child, exited } = spawnOwner(launch)
  child.stdin.write(`${'k'.repeat(43)}\n`)
  await new Promise<void>((resolve) => child.stdout.once('data', () => resolve()))
  return { child, exited, alive: () => child.exitCode === null && child.signalCode === null }
}

describe('MercuryOwnerProcess', () => {
  it('starts in required policy mode with the host key only on stdin and proves readiness', async () => {
    process.env.QUIRKY_TEST_PROVIDER_SECRET = 'must-not-leak'
    try {
      const { launch, observed } = await rig()
      const owner = await MercuryOwnerProcess.start(launch)
      owners.push(owner)
      expect(owner.identity.httpUrl).toMatch(/^http:\/\/127\.0\.0\.1:[0-9]+$/)
      expect(owner.identity.authorityEpoch).toBe(1)
      expect(owner.identity.runtime).toEqual({
        capabilities: [
          'session-authority-v1',
          'execution-policy-v1',
          'mcp-session-binding-v1',
          'quirky-spend-grant-v1',
          'skill-transfer-v1',
          'memory-notes-v1'
        ],
        mcpSessionBinding: { version: 1, headers: ['Quirky-Session-Id'] },
        spendBudget: { version: 1, mode: 'off' },
        ignored: ['future-extension-v9']
      })
      const seen = await observed()
      expect(seen.parentLifetime).toBe(true)
      expect(seen.argv).toEqual(
        expect.arrayContaining(['--require-execution-policy', '--host-key-stdin', '--port', '0'])
      )
      expect(seen.hostKeyLength).toBeGreaterThanOrEqual(32)
      expect(seen.hostKeyInArgv).toBe(false)
      expect(seen.hostKeyInEnv).toBe(false)
      expect(seen.envNames).not.toContain('QUIRKY_TEST_PROVIDER_SECRET')
      expect(seen.envNames).toEqual(expect.arrayContaining(['HERMES_HOME', 'HERMES_RUST_DATA_DIR']))
      // readiness redeemed a keyed ticket; a lease's ticket is keyed and fresh too
      const ticket = await owner.mintSessionTicket()
      expect(ticket.instanceId).toBe(owner.identity.instanceId)
      expect(ticket.expiresAt).toBeGreaterThan(Date.now())
      expect((await observed()).verbs.filter((v) => v.verb === 'session-ticket')).toEqual([
        { verb: 'session-ticket', keyed: true },
        { verb: 'session-ticket', keyed: true }
      ])
    } finally {
      delete process.env.QUIRKY_TEST_PROVIDER_SECRET
    }
  })

  it('drains with the host key and waits for the owner to release the profile', async () => {
    const { launch, observed } = await rig()
    const owner = await MercuryOwnerProcess.start(launch)
    owners.push(owner)
    // the launcher keeps the parent-lifetime pipe open, so the owner does not drain by itself
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(owner.running).toBe(true)
    await expect(probeProfileOwner(launch.dataDir)).resolves.toBe('in-use')
    await expect(owner.drain(15_000)).resolves.toBe('drained')
    expect(owner.running).toBe(false)
    expect((await observed()).verbs.at(-1)).toEqual({ verb: 'rust.drain', keyed: true })
  })

  it('lets an owner whose launcher is gone drain and exit by itself', async () => {
    const { launch } = await rig()
    const owner = await startUnverified(launch)
    await expect(probeProfileOwner(launch.dataDir)).resolves.toBe('in-use')
    // a crashed launcher closes the pipe; no signal or socket call is needed to settle the owner
    owner.child.stdin.end()
    await expect(owner.exited).resolves.toBe(0)
    await expect(probeProfileOwner(launch.dataDir)).resolves.toBe('none')
  })

  it('leaves no owner when the launcher dies before handing over the key', async () => {
    const { launch } = await rig()
    const { child, exited } = spawnOwner(launch)
    child.stdin.end()
    expect(await exited).not.toBe(0)
    await expect(probeProfileOwner(launch.dataDir)).resolves.toBe('none')
  })

  it.each([
    ['crash', 'exited'],
    ['non-loopback', 'endpoint'],
    ['optional-policy', 'policy'],
    ['wrong-profile', 'policy']
  ])('refuses an owner that %s and leaves no process behind', async (mode, failure) => {
    const { launch } = await rig(mode)
    const error = await startFailure(launch)
    expect(error.failure).toBe(failure)
    // the redacted stderr tail never carries the key the fake echoed
    expect(error.message).not.toMatch(/[A-Za-z0-9_-]{43}/)
  })

  it('bounds the startup time of an owner that never reports ready', async () => {
    const { launch } = await rig('hang')
    const started = Date.now()
    const error = await startFailure({ ...launch, startupTimeoutMs: 500 })
    expect(error.failure).toBe('timeout')
    expect(Date.now() - started).toBeLessThan(12_000)
  })
})

describe('a profile under a long data folder', () => {
  it('is supervised through the control socket pointer when the path exceeds sun_path', async () => {
    // shaped like ~/Library/Application Support/Quirky/mercury/<key>/data on a long user name
    const nested = join('Library', 'Application Support', 'Quirky', 'mercury', 'a'.repeat(48))
    const { launch } = await rig('ok', nested)
    expect(Buffer.byteLength(join(launch.dataDir, 'gateway.sock'))).toBeGreaterThan(104)
    const owner = await MercuryOwnerProcess.start(launch)
    owners.push(owner)
    await expect(owner.mintSessionTicket()).resolves.toMatchObject({
      instanceId: owner.identity.instanceId
    })
    await expect(probeProfileOwner(launch.dataDir)).resolves.toBe('in-use')
    await expect(owner.drain(1_000)).resolves.toBe('drained')
    await expect(probeProfileOwner(launch.dataDir)).resolves.toBe('none')
  })
})

/** A private socket that records every byte sent to it and never answers. */
async function listeningDecoy(path: string) {
  const received: string[] = []
  const accepted = new Set<Socket>()
  const server = createServer((connection) => {
    accepted.add(connection)
    connection.on('data', (chunk) => received.push(String(chunk)))
  })
  await new Promise<void>((resolve) => server.listen(path, resolve))
  await chmod(path, 0o600)
  decoys.push(
    () =>
      new Promise<void>((resolve) => {
        accepted.forEach((connection) => connection.destroy())
        server.close(() => resolve())
      })
  )
  return received
}

describe('the pinned control endpoint', () => {
  it('never follows a pointer changed after launch, even on a long profile path', async () => {
    const nested = join('Library', 'Application Support', 'Quirky', 'mercury', 'b'.repeat(48))
    const { launch } = await rig('ok', nested)
    const owner = await MercuryOwnerProcess.start(launch)
    owners.push(owner)
    const decoyFolder = await mkdtemp('/tmp/qma-')
    roots.push(decoyFolder)
    const received = await listeningDecoy(join(decoyFolder, 'control.sock'))
    await writeFile(join(launch.dataDir, 'gateway.sock.path'), join(decoyFolder, 'control.sock'))
    await expect(owner.mintSessionTicket()).resolves.toMatchObject({
      instanceId: owner.identity.instanceId
    })
    await expect(owner.drain(1_000)).resolves.toBe('drained')
    expect(received).toEqual([])
  })

  it('sends nothing to a socket that replaced the pinned one', async () => {
    const { launch } = await rig()
    const owner = await MercuryOwnerProcess.start(launch)
    owners.push(owner)
    const path = join(launch.dataDir, 'gateway.sock')
    await rm(path)
    const received = await listeningDecoy(path)
    await expect(owner.mintSessionTicket()).rejects.toThrow(/replaced/)
    expect(received).toEqual([])
  })
})

describe('probeProfileOwner', () => {
  it.each(['ok', 'misleading-pid'])(
    'reports a live owner it did not start (%s) as in use without signalling or changing it',
    async (mode) => {
      const { launch, observed } = await rig(mode)
      const conflicting = await startUnverified(launch)
      const before = (await observed()).verbs.length
      await expect(probeProfileOwner(launch.dataDir)).resolves.toBe('in-use')
      expect((await observed()).verbs.slice(before)).toEqual([{ verb: 'identify', keyed: false }])
      expect(conflicting.alive()).toBe(true)
    }
  )

  it('treats an unanswered socket as in use, never as proof the owner is gone', async () => {
    const { launch } = await rig()
    const accepted = new Set<Socket>()
    // consumes and never answers; accepted sockets are destroyed so teardown never waits on them
    const silent = createServer((connection) => {
      accepted.add(connection)
      connection.resume()
    })
    const path = join(launch.dataDir, 'gateway.sock')
    await new Promise<void>((resolve) => silent.listen(path, resolve))
    await chmod(path, 0o600)
    try {
      await expect(probeProfileOwner(launch.dataDir)).resolves.toBe('in-use')
    } finally {
      accepted.forEach((connection) => connection.destroy())
      await new Promise((resolve) => silent.close(resolve))
    }
  })

  it('reports a profile free once its owner has exited, even with its socket file left', async () => {
    const { launch } = await rig()
    const owner = await MercuryOwnerProcess.start(launch)
    await owner.drain(1_000)
    await expect(probeProfileOwner(launch.dataDir)).resolves.toBe('none')
  })
})

describe('loopbackEndpoint', () => {
  const record = (http: string, ws: string) => ({
    implementation: 'hermes-rust',
    protocol: 'hermes-gateway-v1',
    http_url: http,
    websocket_url: ws
  })

  it('accepts only the private loopback listener on one port', () => {
    expect(loopbackEndpoint(record('http://127.0.0.1:4100', 'ws://127.0.0.1:4100/api/ws'))).toEqual(
      {
        httpUrl: 'http://127.0.0.1:4100',
        websocketUrl: 'ws://127.0.0.1:4100/api/ws'
      }
    )
    for (const [http, ws] of [
      ['http://localhost:4100', 'ws://localhost:4100/api/ws'],
      ['https://127.0.0.1:4100', 'wss://127.0.0.1:4100/api/ws'],
      ['http://127.0.0.1:4100', 'ws://127.0.0.1:4101/api/ws'],
      ['http://127.0.0.1:4100', 'ws://127.0.0.1:4100/api/ws?token=x'],
      ['http://user@127.0.0.1:4100', 'ws://127.0.0.1:4100/api/ws']
    ]) {
      expect(() => loopbackEndpoint(record(http, ws))).toThrow(MercuryOwnerStartError)
    }
  })
})
