import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { isDaemonRequestFrame, isHelloFrame } from '../daemon/daemon-client-frame-guards'
import { activeDaemonEndpoint, selectDaemonEndpoint } from '../daemon/daemon-endpoint-generation'
import { getDaemonRuntimeDir } from '../daemon/daemon-launch-paths'
import { stopNewerDaemonWithoutRelayReaders } from '../daemon/daemon-newer-relay-custody'
import { PROVIDER_RELAY_PROTOCOL_VERSION } from '../daemon/daemon-provider-relay-protocol'
import { ensureDaemonSocketDir } from '../daemon/daemon-socket-endpoint-path'
import { getDaemonSocketPath, getDaemonTokenPath } from '../daemon/daemon-spawner'
import { createNdjsonParser, encodeNdjson } from '../daemon/ndjson'
import { PROTOCOL_VERSION } from '../daemon/types'
import { foundAgentSessionRecord } from '../runtime/agent-session-record-founding'
import { createStructuredAgentSessionOwnerProbe } from '../runtime/structured-agent-session-owner-probe'
import { connectProviderRelayChannel } from './connect-provider-relay-channel'

let profile: string
let relocatedDir: string | undefined
const servers = new Set<Server>()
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
  for (const socket of peers) {
    socket.destroy()
  }
  peers.clear()
  for (const server of servers) {
    if (server.listening) {
      const closed = Promise.withResolvers<void>()
      server.close(() => closed.resolve())
      await closed.promise
    }
  }
  servers.clear()
  if (relocatedDir) {
    await rm(relocatedDir, { recursive: true, force: true })
    relocatedDir = undefined
  }
  await rm(profile, { recursive: true, force: true })
})

async function serveProfileDaemon({
  version = PROTOCOL_VERSION,
  endpoint = version,
  relay = true,
  acpPrompt,
  tokenOnDisk = token,
  replaceNonceOnStream = false
}: {
  version?: number
  endpoint?: number
  relay?: boolean
  acpPrompt?: unknown
  tokenOnDisk?: string
  replaceNonceOnStream?: boolean
} = {}): Promise<void> {
  const runtimeDir = getDaemonRuntimeDir()
  const socketPath = getDaemonSocketPath(runtimeDir, endpoint)
  if (dirname(socketPath) !== runtimeDir) {
    relocatedDir = dirname(socketPath)
  }
  ensureDaemonSocketDir(socketPath)
  await writeFile(getDaemonTokenPath(runtimeDir, endpoint), tokenOnDisk, { mode: 0o600 })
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
  servers.add(listener)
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
  await expect(connectProviderRelayChannel(version, undefined, 'another-start')).resolves.toBeNull()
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

it('stays uncertain when a replaced daemon hides another endpoint it cannot authenticate', async () => {
  const runtimeDir = getDaemonRuntimeDir()
  selectDaemonEndpoint(runtimeDir, 'replacement-app')
  await serveProfileDaemon({ endpoint: activeDaemonEndpoint(runtimeDir) })
  await serveProfileDaemon({ tokenOnDisk: 'incorrect-token' })
  await expect(
    connectProviderRelayChannel(PROTOCOL_VERSION, undefined, 'another-start')
  ).rejects.toThrow(/Invalid daemon hello/)
})

it('frees a chat whose daemon was replaced only once its process group is gone', async () => {
  await serveProfileDaemon()
  const agent = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1_000)'], {
    detached: true,
    stdio: 'ignore'
  })
  const exited = once(agent, 'exit')
  vi.stubGlobal('process', Object.create(process, { type: { value: 'browser' } }))
  try {
    if (!agent.pid) {
      throw new Error('The agent process did not start')
    }
    const founded = foundAgentSessionRecord(
      {
        sessionId: 'kept-chat',
        provider: 'claude',
        location: {
          executionHostId: 'local',
          wslDistro: null,
          workspaceId: 'folder-1',
          workspaceKind: 'folder'
        },
        accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/account' }
      },
      { claimKeyId: 'key-1', now: 1 }
    )
    const relay = {
      relayId: 'relay-1',
      daemonInstance: 'replaced-daemon',
      protocolVersion: PROTOCOL_VERSION
    }
    const record = {
      ...founded,
      lease: {
        ...founded.lease,
        ownerProcess: {
          hostId: 'local',
          pid: agent.pid,
          processStartTimeMs: null,
          spawnToken: 'token-1',
          relay
        }
      }
    }
    const probe = createStructuredAgentSessionOwnerProbe('local')
    await expect(probe(record)).resolves.toEqual({
      outcome: 'indeterminate',
      reason: 'lost relay may still own a provider process group'
    })
    agent.kill('SIGKILL')
    await exited
    await expect(probe(record)).resolves.toEqual({ outcome: 'pid-absent' })
  } finally {
    agent.kill('SIGKILL')
    vi.unstubAllGlobals()
  }
})
