/// <reference lib="es2024.promise" />
import { randomBytes } from 'node:crypto'
import {
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { serveLocalModules } from '../main/local-modules/cli-socket'
import {
  getQuirkyProfileDirectory,
  getQuirkyProfileIndexPath,
  writeProfileIndex
} from '../main/quirky-profiles/profile-index-store'
import {
  LOCAL_MODULE_CLI_PROTOCOL,
  LOCAL_MODULE_CLI_REQUEST_BYTES,
  discoverLocalModuleCliEndpoints,
  localModuleCliPaths,
  readLocalModuleCliFrame,
  readLocalModuleCliMetadata
} from '../shared/local-modules/cli-transport'
import type { LocalModuleCommand, LocalModuleResult } from '../shared/local-modules/control'
import {
  createDefaultLocalQuirkyProfile,
  QUIRKY_PROFILE_INDEX_SCHEMA_VERSION
} from '../shared/quirky-profiles'
import {
  LocalModuleCliResponseSchema,
  LocalModuleResultSchema
} from '../shared/local-modules/cli-transport'
import type { LocalCliBuildManifest } from '../shared/local-modules/cli-build'
import { encodeNdjson } from '../shared/main-process-ndjson-framer'
import type * as NdjsonFramerModule from '../shared/main-process-ndjson-framer'
import { computeLocalCliBuildId } from './local-build/build-id'
import { callLocalModules } from './local-modules-client'

// spies on what the client puts on the wire while keeping the real framer
vi.mock('../shared/main-process-ndjson-framer', async (importOriginal) => {
  const actual = await importOriginal<typeof NdjsonFramerModule>()
  return { ...actual, encodeNdjson: vi.fn(actual.encodeNdjson) }
})

function buildManifest(targetInstance: string, protocols = [LOCAL_MODULE_CLI_PROTOCOL]) {
  const overlays = [{ id: 'src/a.ts', digest: 'a'.repeat(64) }]
  const manifest: LocalCliBuildManifest = {
    buildId: computeLocalCliBuildId(overlays, '1.0.0'),
    installedVersion: '1.0.0',
    protocols,
    overlays,
    targetInstance
  }
  return manifest
}

function result(instance: string, revision: number): LocalModuleResult {
  return {
    status: { instance, revision, enabled: true, available: true, bindings: [], windows: [] }
  }
}

async function rawRequest(path: string, frame: string): Promise<unknown> {
  const socket = createConnection(path)
  socket.on('error', () => socket.destroy())
  socket.once('connect', () => {
    socket.write(frame)
  })
  try {
    return await readLocalModuleCliFrame(socket, 1024, 2000)
  } finally {
    socket.destroy()
  }
}

describe('desktop local modules CLI socket', () => {
  let root: string
  let profile: string
  let otherProfile: string
  const stopListening: (() => void)[] = []

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'local-modules-cli-'))
    const userData = join(root, '开发'.repeat(30))
    vi.stubEnv('QUIRKY_USER_DATA_PATH', userData)
    const other = createDefaultLocalQuirkyProfile(0)
    const active = { ...other, id: 'active-profile' }
    profile = getQuirkyProfileDirectory(active.id, userData)
    otherProfile = getQuirkyProfileDirectory(other.id, userData)
    mkdirSync(profile, { recursive: true })
    mkdirSync(otherProfile, { recursive: true })
    writeProfileIndex(getQuirkyProfileIndexPath(userData), {
      schemaVersion: QUIRKY_PROFILE_INDEX_SCHEMA_VERSION,
      activeProfileId: active.id,
      profiles: [other, active]
    })
  })

  afterEach(() => {
    for (const stop of stopListening) {
      stop()
    }
    stopListening.length = 0
    rmSync(root, { recursive: true, force: true })
    vi.unstubAllEnvs()
  })

  async function start(
    suffix: string,
    directory = profile,
    command?: (cmd: LocalModuleCommand) => Promise<LocalModuleResult>
  ) {
    const instance = `desktop-${basename(root)}-${suffix}`
    let revision = 0
    const stop = serveLocalModules(
      directory,
      instance,
      command ??
        (async (request) => {
          if (request.action === 'reset') {
            revision += 1
          }
          return result(instance, revision)
        })
    )
    stopListening.push(stop)
    // net.Server publishes its listening event on the next tick.
    await nextTurn()
    const [endpoint] = discoverLocalModuleCliEndpoints({ instance })
    if (!endpoint) {
      throw new Error(`Test desktop ${instance} did not publish a CLI endpoint.`)
    }
    return { instance, endpoint, stop }
  }

  it('defaults to the active profile under a long multibyte data path and lets an explicit ID select another profile', async () => {
    const first = await start('active')
    const second = await start('other', otherProfile)

    await expect(callLocalModules({ action: 'reset' })).resolves.toMatchObject({
      status: { instance: first.instance, revision: 1 }
    })
    await expect(callLocalModules({ action: 'status' }, second.instance)).resolves.toMatchObject({
      status: { instance: second.instance, revision: 0 }
    })
    await expect(callLocalModules({ action: 'reset' }, second.instance)).resolves.toMatchObject({
      status: { instance: second.instance, revision: 1 }
    })
  })

  it('does not dispatch to either desktop when the active profile is ambiguous', async () => {
    const first = await start('one')
    const second = await start('two')

    await expect(callLocalModules({ action: 'reset' })).rejects.toThrow('--instance')
    await expect(callLocalModules({ action: 'status' }, first.instance)).resolves.toMatchObject({
      status: { instance: first.instance, revision: 0 }
    })
    await expect(callLocalModules({ action: 'reset' }, second.instance)).resolves.toMatchObject({
      status: { instance: second.instance, revision: 1 }
    })
    first.stop()
    await expect(callLocalModules({ action: 'status' })).resolves.toMatchObject({
      status: { instance: second.instance, revision: 1 }
    })
  })

  it('ignores a private socket left behind by a dead listener when resolving the active profile', async () => {
    const stale = await start('stale')
    const live = await start('live')
    const directory = dirname(stale.endpoint.socket)
    const paths = localModuleCliPaths(directory)
    const spare = join(directory, 'spare.sock')
    try {
      // A hard link leaves a real socket inode behind when libuv unlinks its bind name.
      linkSync(paths.socket, spare)
      stale.stop()
      renameSync(spare, paths.socket)
      const { version, instance, profile, token } = stale.endpoint
      writeFileSync(paths.metadata, JSON.stringify({ version, instance, profile, token }), {
        mode: 0o600
      })

      await expect(callLocalModules({ action: 'reset' })).resolves.toMatchObject({
        status: { instance: live.instance, revision: 1 }
      })
      await expect(callLocalModules({ action: 'reset' }, stale.instance)).rejects.toThrow(
        'No command was sent'
      )
      await expect(callLocalModules({ action: 'status' })).resolves.toMatchObject({
        status: { instance: live.instance, revision: 1 }
      })
    } finally {
      stale.stop()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('does not dispatch invalid credentials, forged approval or oversized frames', async () => {
    const { endpoint } = await start('auth')
    const request = {
      version: LOCAL_MODULE_CLI_PROTOCOL,
      token: endpoint.token,
      command: { action: 'reset' }
    }
    const invalid = [
      JSON.stringify({ ...request, token: randomBytes(32).toString('hex') }),
      JSON.stringify({ ...request, command: { action: 'reset', approved: true } }),
      `${' '.repeat(LOCAL_MODULE_CLI_REQUEST_BYTES)}${JSON.stringify(request)}`
    ]
    for (const frame of invalid) {
      await expect(rawRequest(endpoint.socket, `${frame}\n`)).resolves.toMatchObject({ ok: false })
    }
    await expect(callLocalModules({ action: 'reset' })).resolves.toMatchObject({
      status: { revision: 1 }
    })
  })

  it('refuses nonprivate credentials and leaves a different boot owner’s metadata untouched', async () => {
    const { instance, endpoint, stop } = await start('metadata')
    const paths = localModuleCliPaths(dirname(endpoint.socket))
    chmodSync(paths.metadata, 0o644)
    try {
      await expect(callLocalModules({ action: 'status' }, instance)).rejects.toThrow(
        'No running Quirky desktop'
      )
    } finally {
      chmodSync(paths.metadata, 0o600)
    }
    const replacement = {
      version: endpoint.version,
      instance,
      profile: endpoint.profile,
      token: randomBytes(32).toString('hex')
    }
    writeFileSync(paths.metadata, JSON.stringify(replacement))
    try {
      stop()
      const uid = process.geteuid?.()
      if (uid === undefined) {
        throw new Error('Tests require a local Unix user.')
      }
      expect(readLocalModuleCliMetadata(paths.metadata, uid)).toEqual(replacement)
      await expect(callLocalModules({ action: 'status' }, instance)).rejects.toThrow(
        'No running Quirky desktop'
      )
    } finally {
      rmSync(dirname(paths.metadata), { recursive: true, force: true })
    }
  })

  it('disconnects in-flight callers and rejects old credentials after restarting the same instance', async () => {
    const entered = Promise.withResolvers<void>()
    const pending = Promise.withResolvers<LocalModuleResult>()
    const first = await start('restart', profile, async () => {
      entered.resolve()
      return pending.promise
    })
    const lost = expect(callLocalModules({ action: 'reset' }, first.instance)).rejects.toThrow(
      'Check dev status'
    )
    await entered.promise
    first.stop()
    const second = await start('restart')
    pending.resolve(result(first.instance, 99))

    await lost
    const stale = {
      version: LOCAL_MODULE_CLI_PROTOCOL,
      token: first.endpoint.token,
      command: { action: 'reset' }
    }
    await expect(
      rawRequest(second.endpoint.socket, `${JSON.stringify(stale)}\n`)
    ).resolves.toMatchObject({ ok: false })
    await expect(callLocalModules({ action: 'status' }, second.instance)).resolves.toMatchObject({
      status: { instance: second.instance, revision: 0 }
    })
  })

  describe('local build handshake', () => {
    it('parses a status from a host that predates identity fields', () => {
      expect(LocalModuleResultSchema.safeParse(result('desktop-old', 0)).success).toBe(true)
    })

    it('sends no handshake without a manifest and reports identity in the response', async () => {
      vi.stubEnv('QUIRKY_LOCAL_BUILD_PLAN', 'plan')
      const { instance } = await start('plain')
      vi.mocked(encodeNdjson).mockClear()

      const reply = await callLocalModules({ action: 'status' }, instance)

      expect(reply.status).toMatchObject({ protocol: LOCAL_MODULE_CLI_PROTOCOL, isolated: true })
      expect(vi.mocked(encodeNdjson).mock.calls.map(([request]) => request)).toEqual([
        expect.not.objectContaining({ handshake: expect.anything() })
      ])
    })

    it('runs a command once against the isolated instance its manifest names', async () => {
      vi.stubEnv('QUIRKY_LOCAL_BUILD_PLAN', 'plan')
      const { instance } = await start('isolated')

      await expect(
        callLocalModules({ action: 'reset' }, undefined, buildManifest(instance))
      ).resolves.toMatchObject({ status: { instance, revision: 1 } })
    })

    it('refuses a production host before dispatching unless --instance names it', async () => {
      const { instance } = await start('production')
      const manifest = buildManifest(instance)

      await expect(callLocalModules({ action: 'reset' }, undefined, manifest)).rejects.toThrow(
        'not an isolated development instance'
      )
      await expect(callLocalModules({ action: 'status' }, instance)).resolves.toMatchObject({
        status: { revision: 0 }
      })
      await expect(
        callLocalModules({ action: 'reset' }, instance, manifest)
      ).resolves.toMatchObject({ status: { revision: 1 } })
    })

    it('refuses an --instance that is not the build target', async () => {
      const { instance } = await start('target')

      await expect(
        callLocalModules({ action: 'reset' }, `${instance}-other`, buildManifest(instance))
      ).rejects.toThrow('does not match')
    })

    it('refuses a host protocol the build does not speak, and a build protocol the host does not speak', async () => {
      vi.stubEnv('QUIRKY_LOCAL_BUILD_PLAN', 'plan')
      const { instance, endpoint } = await start('protocol')
      const hostProtocol = new RegExp(`\\b${LOCAL_MODULE_CLI_PROTOCOL}\\b`)
      const buildProtocol = /\b2\b/

      const clientFailure = await callLocalModules(
        { action: 'reset' },
        undefined,
        buildManifest(instance, [2])
      ).catch((error: unknown) => error)
      expect(clientFailure).toBeInstanceOf(Error)
      const clientMessage = clientFailure instanceof Error ? clientFailure.message : ''
      expect(clientMessage).toMatch(hostProtocol)
      expect(clientMessage).toMatch(buildProtocol)
      const request = {
        version: LOCAL_MODULE_CLI_PROTOCOL,
        token: endpoint.token,
        command: { action: 'reset' },
        handshake: { buildId: 'a'.repeat(64), protocol: 2, instance }
      }
      const response = LocalModuleCliResponseSchema.parse(
        await rawRequest(endpoint.socket, `${JSON.stringify(request)}\n`)
      )
      expect(response.ok).toBe(false)
      if (!response.ok) {
        expect(response.error).toMatch(hostProtocol)
        expect(response.error).toMatch(buildProtocol)
      }
      await expect(callLocalModules({ action: 'status' }, instance)).resolves.toMatchObject({
        status: { revision: 0 }
      })
    })
  })
})
