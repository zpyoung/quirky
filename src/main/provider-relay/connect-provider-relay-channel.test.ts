import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { isDaemonRequestFrame, isHelloFrame } from '../daemon/daemon-client-frame-guards'
import { getDaemonRuntimeDir } from '../daemon/daemon-launch-paths'
import { stopNewerDaemonWithoutRelayReaders } from '../daemon/daemon-newer-relay-custody'
import { PROVIDER_RELAY_PROTOCOL_VERSION } from '../daemon/daemon-provider-relay-protocol'
import { ensureDaemonSocketDir } from '../daemon/daemon-socket-endpoint-path'
import { getDaemonSocketPath, getDaemonTokenPath } from '../daemon/daemon-spawner'
import { createNdjsonParser, encodeNdjson } from '../daemon/ndjson'
import { PROTOCOL_VERSION } from '../daemon/types'
import { connectProviderRelayChannel } from './connect-provider-relay-channel'

let profile: string
let server: Server | undefined
let relocatedDir: string | undefined
const peers = new Set<Socket>()
const token = 'profile-daemon-test-token'
const launchNonce = 'authenticated-profile-daemon'

vi.mock('../../shared/app-environment', () => ({
  getAppEnvironment: () => ({ getPath: () => profile })
}))

beforeEach(async () => {
  profile = await mkdtemp(join(tmpdir(), 'qrl-'))
})

afterEach(async () => {
  const listeningServer = server
  server = undefined
  for (const socket of peers) {
    socket.destroy()
  }
  peers.clear()
  if (listeningServer?.listening) {
    const closed = Promise.withResolvers<void>()
    listeningServer.close(() => closed.resolve())
    await closed.promise
  }
  if (relocatedDir) {
    await rm(relocatedDir, { recursive: true, force: true })
    relocatedDir = undefined
  }
  await rm(profile, { recursive: true, force: true })
})

async function serveProfileDaemon({
  version = PROTOCOL_VERSION,
  relay = true,
  acpPrompt,
  tokenOnDisk = token,
  replaceNonceOnStream = false
}: {
  version?: number
  relay?: boolean
  acpPrompt?: unknown
  tokenOnDisk?: string
  replaceNonceOnStream?: boolean
} = {}): Promise<void> {
  const runtimeDir = getDaemonRuntimeDir()
  const socketPath = getDaemonSocketPath(runtimeDir, version)
  if (dirname(socketPath) !== runtimeDir) {
    relocatedDir = dirname(socketPath)
  }
  ensureDaemonSocketDir(socketPath)
  await writeFile(getDaemonTokenPath(runtimeDir, version), tokenOnDisk, { mode: 0o600 })
  const listener = createServer((socket) => {
    peers.add(socket)
    socket.on('close', () => peers.delete(socket))
    let authenticated = false
    const parser = createNdjsonParser((message) => {
      if (!authenticated) {
        if (!isHelloFrame(message) || message.token !== token || message.version !== version) {
          socket.end(encodeNdjson({ type: 'hello', ok: false, error: 'Invalid daemon hello' }))
          return
        }
        authenticated = true
        socket.write(
          encodeNdjson({
            type: 'hello',
            ok: true,
            daemonIdentity: {
              pid: process.pid,
              startedAtMs: 1,
              launchNonce:
                replaceNonceOnStream && message.role === 'stream'
                  ? 'different-daemon'
                  : launchNonce,
              ...(relay ? { providerRelay: true, providerRelayKeep: true } : {}),
              ...(acpPrompt !== undefined ? { providerRelayAcp: acpPrompt } : {})
            }
          })
        )
      } else if (isDaemonRequestFrame(message) && message.type === 'relayList') {
        socket.write(encodeNdjson({ id: message.id, ok: true, payload: { relays: [] } }))
      }
    })
    socket.setEncoding('utf8').on('data', (chunk: string) => parser.feed(chunk))
  })
  server = listener
  const listening = Promise.withResolvers<void>()
  listener.once('error', listening.reject)
  listener.listen(socketPath, listening.resolve)
  await listening.promise
}

it.each([undefined, PROVIDER_RELAY_PROTOCOL_VERSION])(
  'opens the profile-local daemon pair for requested protocol %s',
  async (version) => {
    await serveProfileDaemon({ version: version ?? PROTOCOL_VERSION })
    const channel = await connectProviderRelayChannel(version)
    if (!channel) {
      throw new Error('Expected a relay-capable endpoint')
    }
    try {
      expect(channel.protocolVersion).toBe(version ?? PROTOCOL_VERSION)
      expect(channel.daemonInstance).toBe(launchNonce)
      expect(channel.supportsAcpPrompt).toBe(false)
      await expect(channel.list()).resolves.toEqual({ relays: [] })
    } finally {
      channel.disconnect()
    }
  }
)

it.each([
  { capability: true, supported: true },
  { capability: 'true', supported: false }
])(
  'negotiates ACP prompt retention only for a literal true hello capability ($supported)',
  async ({ capability, supported }) => {
    await serveProfileDaemon({ acpPrompt: capability })
    const channel = await connectProviderRelayChannel()
    try {
      expect(channel?.supportsAcpPrompt).toBe(supported)
    } finally {
      channel?.disconnect()
    }
  }
)

it('returns incapable for old or unattachable versions and an authenticated host without relay support', async () => {
  await expect(connectProviderRelayChannel(PROVIDER_RELAY_PROTOCOL_VERSION - 1)).resolves.toBeNull()
  await expect(connectProviderRelayChannel(PROTOCOL_VERSION + 1)).resolves.toBeNull()
  await serveProfileDaemon({ relay: false, acpPrompt: true })
  await expect(connectProviderRelayChannel()).resolves.toBeNull()
})

it('reopens a newer daemon only for its authenticated recorded lease and holds its terminals', async () => {
  const version = PROTOCOL_VERSION + 1
  await serveProfileDaemon({ version })
  await expect(connectProviderRelayChannel(version)).resolves.toBeNull()
  await expect(connectProviderRelayChannel(version, undefined, 'another-start')).rejects.toThrow(
    /no longer matches the recorded start/
  )
  const channel = await connectProviderRelayChannel(version, undefined, launchNonce)
  if (!channel) {
    throw new Error('The recorded relay generation was not connected')
  }
  const runtime = getDaemonRuntimeDir()
  const kill = vi.fn(async () => true)
  try {
    await expect(channel.list()).resolves.toEqual({ relays: [] })
    await expect(
      channel.spawn({ command: 'unused', args: [], cwd: runtime, env: {} }, 'new')
    ).rejects.toThrow(/only reconnects existing chats/)
    await expect(stopNewerDaemonWithoutRelayReaders(runtime, version, kill)).resolves.toBe(false)
    expect(kill).not.toHaveBeenCalled()
  } finally {
    channel.disconnect()
  }
  const stop = Promise.withResolvers<boolean>()
  const reopening = stopNewerDaemonWithoutRelayReaders(runtime, version, () => stop.promise)
  try {
    await expect(connectProviderRelayChannel(version, undefined, launchNonce)).rejects.toThrow(
      /newer daemon is being stopped/
    )
  } finally {
    stop.resolve(true)
    await expect(reopening).resolves.toBe(true)
  }
})

it('does not turn a missing exact-version endpoint into an incapable host', async () => {
  await expect(connectProviderRelayChannel(PROVIDER_RELAY_PROTOCOL_VERSION)).rejects.toMatchObject({
    code: 'ENOENT'
  })
})

it('does not treat an authentication refusal as an incapable host', async () => {
  await serveProfileDaemon({ tokenOnDisk: 'incorrect-token', acpPrompt: true })
  await expect(connectProviderRelayChannel()).rejects.toThrow(/Invalid daemon hello/)
})

it('rejects when the authenticated daemon changes between the two sockets', async () => {
  await serveProfileDaemon({ replaceNonceOnStream: true })
  await expect(connectProviderRelayChannel()).rejects.toThrow(/identity changed/)
})
