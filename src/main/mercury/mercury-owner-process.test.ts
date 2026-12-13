import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import {
  loopbackEndpoint,
  MercuryOwnerProcess,
  MercuryOwnerStartError
} from './mercury-owner-process'

const FAKE_GATEWAY = fileURLToPath(
  new URL('./__fixtures__/fake-mercury-gateway.mjs', import.meta.url)
)
const roots: string[] = []
const owners: MercuryOwnerProcess[] = []

afterEach(async () => {
  await Promise.all(owners.splice(0).map((owner) => owner.terminate()))
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

// short root: the control socket path must stay under the platform's sun_path limit
async function rig(mode = 'ok') {
  const root = await mkdtemp(join(tmpdir(), 'qm-'))
  roots.push(root)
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

describe('MercuryOwnerProcess', () => {
  it('starts in required policy mode with the host key only on stdin and proves readiness', async () => {
    process.env.QUIRKY_TEST_PROVIDER_SECRET = 'must-not-leak'
    try {
      const { launch, observed } = await rig()
      const owner = await MercuryOwnerProcess.start(launch)
      owners.push(owner)
      expect(owner.identity.httpUrl).toMatch(/^http:\/\/127\.0\.0\.1:[0-9]+$/)
      expect(owner.identity.authorityEpoch).toBe(1)
      const seen = await observed()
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
    await expect(owner.drain(15_000)).resolves.toBe('drained')
    expect(owner.running).toBe(false)
    expect((await observed()).verbs.at(-1)).toEqual({ verb: 'rust.drain', keyed: true })
  })

  it('settles an owner left by an earlier run, whose key it cannot present', async () => {
    const { launch, observed } = await rig()
    const stray = await MercuryOwnerProcess.start(launch)
    owners.push(stray)
    await expect(drainStrayOwner(launch.dataDir, 50)).resolves.toBe(true)
    await stray.exited
    // a keyless lifecycle request is refused in required mode, so the stray was signalled
    expect((await observed()).verbs).toContainEqual({ verb: 'rust.drain', keyed: false })
    await expect(drainStrayOwner(launch.dataDir, 50)).resolves.toBe(false)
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
