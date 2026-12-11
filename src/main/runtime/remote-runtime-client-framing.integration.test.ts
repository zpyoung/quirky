import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import nacl from 'tweetnacl'
import { WebSocketServer, type WebSocket } from 'ws'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { E2EEChannel } from './rpc/e2ee-channel'
import {
  sendRemoteRuntimeRequest,
  subscribeRemoteRuntimeRequest
} from '../../shared/remote-runtime-client'
import { COMPRESSED_FRAMES_CLIENT_CAPABILITY } from '../../shared/paired-e2ee-compressed-frame'
import { createRemoteRuntimeClientHandshake } from '../../shared/remote-runtime-client-framing'
import { RemoteRuntimeRequestConnection } from '../../shared/remote-runtime-request-connection'
import { RemoteRuntimeSharedControlConnection } from '../../shared/remote-runtime-shared-control-connection'
import { openRemoteRuntimePassthroughSocket } from '../../shared/remote-runtime-passthrough-socket'
import {
  configureRemoteRuntimeE2EEV2HostLatch,
  REMOTE_RUNTIME_E2EE_V2_HOSTS_FILENAME
} from '../../shared/remote-runtime-e2ee-v2-host-latch'
import type { PairedRuntimeConnection } from '../../shared/paired-runtime-connection'
import { writeSecureJsonFile } from '../../shared/secure-file'
import type * as AuthValidation from './rpc/mobile-e2ee-auth-validation'
import {
  E2EE_V2_AES256GCM_RUNTIME_CAPABILITY,
  E2EE_V2_TOKEN_CAPABILITIES_RUNTIME_CAPABILITY
} from '../../shared/device-key-capability'

// Hosts released between v2 and capability-carrying v2 token auth refused the extra field.
const TOKEN_FOR_HOST_WITHOUT_V2_TOKEN_CAPABILITIES = 'device-token-v2-exact'
vi.mock('./rpc/mobile-e2ee-auth-validation', async (importOriginal) => {
  const actual = await importOriginal<typeof AuthValidation>()
  return {
    ...actual,
    authenticateMobileE2EE: (args: Parameters<typeof actual.authenticateMobileE2EE>[0]) => {
      const auth = JSON.parse(args.plaintext)
      return args.v2Session &&
        auth.deviceToken === TOKEN_FOR_HOST_WITHOUT_V2_TOKEN_CAPABILITIES &&
        auth.clientCapabilities !== undefined
        ? ({ ok: false, code: 'bad_auth' } as const)
        : actual.authenticateMobileE2EE(args)
    }
  }
})

// Large and repetitive, so the host sends it as a compressed frame to clients that read them.
const TERMINAL_OUTPUT = Buffer.from('\x1b[32m$ pnpm test\x1b[0m ok\r\n'.repeat(400))

// current-behind-v2-blocker: a current host behind something on the path that refuses v2 hellos.
// current-v2-device: a current host whose row for this device already signed in with v2.
type HostKind =
  | 'current'
  | 'current-aes'
  | 'current-before-aes'
  | 'current-strict'
  | 'current-behind-v2-blocker'
  | 'current-v2-device'
  | 'v2-without-token-capabilities'
  | 'pre-v2'
type TestHost = {
  connection: PairedRuntimeConnection
  authFramings: ('legacy' | 'v2')[]
  hellos: ('legacy' | 'base-v2' | 'aes-offer')[]
  capabilities: unknown[]
  requests: string[]
  readonly framesAfterHello: number
  close: () => Promise<void>
}

const openHosts: TestHost[] = []
let userDataPath = ''

async function startHost(
  kind: HostKind,
  keyPair = nacl.box.keyPair(),
  beforeLegacyReady?: () => void
): Promise<TestHost> {
  const publicKeyB64 = Buffer.from(keyPair.publicKey).toString('base64')
  const token =
    kind === 'v2-without-token-capabilities'
      ? TOKEN_FOR_HOST_WITHOUT_V2_TOKEN_CAPABILITIES
      : 'device-token'
  const authFramings: TestHost['authFramings'] = []
  const hellos: TestHost['hellos'] = []
  const capabilities: unknown[] = []
  const requests: string[] = []
  let framesAfterHello = 0
  const hostCapabilities: string[] = kind.startsWith('current')
    ? [E2EE_V2_TOKEN_CAPABILITIES_RUNTIME_CAPABILITY]
    : []
  if (kind === 'current-aes') {
    hostCapabilities.push(E2EE_V2_AES256GCM_RUNTIME_CAPABILITY)
  }
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  server.on('connection', (ws: WebSocket) => {
    let sawHello = false
    const channel = new E2EEChannel(ws, {
      serverSecretKey: keyPair.secretKey,
      requireV2: kind === 'current-strict',
      resolveAuthenticatedDevice: (candidate) =>
        candidate === token
          ? {
              deviceId: 'device-1',
              scope: 'runtime',
              clientId: candidate,
              callerFingerprint: 'fingerprint',
              credentialRevision: 0,
              deviceToken: candidate,
              ...(kind === 'current-v2-device' ? { requiresE2EEV2: true as const } : {})
            }
          : null,
      onReady: (ready) => {
        authFramings.push(ready.transcriptHashB64 ? 'v2' : 'legacy')
        capabilities.push(ready.clientCapabilities)
      },
      onError: (code, reason) => ws.close(code, reason)
    })
    channel.onMessage((plaintext, reply, replyBinary) => {
      const { id, method } = JSON.parse(plaintext)
      requests.push(`${method} over ${channel.transcriptHashB64 ? 'v2' : 'legacy'}`)
      if (method === 'test.binary') {
        replyBinary(new Uint8Array([1, 2, 3]))
        return
      }
      const result =
        method === 'status.get'
          ? { capabilities: hostCapabilities }
          : method === 'test.output'
            ? TERMINAL_OUTPUT.toString()
            : 'pong'
      reply(JSON.stringify({ id, ok: true, result, _meta: { runtimeId: 'r' } }))
      if (method === 'test.output') {
        replyBinary(TERMINAL_OUTPUT, { compressible: true })
      }
    })
    ws.on('message', (data: Buffer) => {
      const text = data.toString()
      if (!sawHello) {
        sawHello = true
        const hello = JSON.parse(text)
        const offeredCipher = hello.capabilities?.ciphers?.includes('aes-256-gcm') === true
        hellos.push(hello.v === 2 ? (offeredCipher ? 'aes-offer' : 'base-v2') : 'legacy')
        // A host from before v2 rejects a hello without a legacy public key.
        const refusesV2 = kind === 'pre-v2' || kind === 'current-behind-v2-blocker'
        if (
          (refusesV2 && !hello.publicKeyB64) ||
          (kind === 'current-before-aes' && offeredCipher)
        ) {
          ws.close(4001, hello.v === 2 ? 'Invalid e2ee_hello v2' : 'Invalid e2ee_hello')
          return
        }
        if (hello.v !== 2) {
          beforeLegacyReady?.()
        }
      } else {
        framesAfterHello++
      }
      channel.handleRawMessage(text)
    })
  })
  await new Promise<void>((resolve) => server.once('listening', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  const host: TestHost = {
    connection: {
      endpoint: `ws://127.0.0.1:${port}`,
      hostPublicKeyB64: publicKeyB64,
      credential: { kind: 'token', deviceToken: token }
    },
    authFramings,
    hellos,
    capabilities,
    requests,
    get framesAfterHello() {
      return framesAfterHello
    },
    close: () =>
      new Promise((resolve) => {
        for (const client of server.clients) {
          client.terminate()
        }
        server.close(() => resolve())
      })
  }
  openHosts.push(host)
  return host
}

function ping(host: TestHost): Promise<unknown> {
  return sendRemoteRuntimeRequest(
    host.connection,
    'status.ping',
    undefined,
    5_000,
    undefined,
    undefined,
    ['test.capability.v1']
  ).then((response) => (response.ok ? response.result : response.error))
}

function latchedHosts(): string[] {
  return JSON.parse(readFileSync(join(userDataPath, REMOTE_RUNTIME_E2EE_V2_HOSTS_FILENAME), 'utf8'))
    .hosts
}

beforeEach(() => {
  userDataPath = mkdtempSync(join(tmpdir(), 'quirky-e2ee-v2-latch-'))
  configureRemoteRuntimeE2EEV2HostLatch(userDataPath)
})

afterEach(async () => {
  await Promise.all(openHosts.splice(0).map((host) => host.close()))
  configureRemoteRuntimeE2EEV2HostLatch(null)
  rmSync(userDataPath, { recursive: true, force: true })
})

describe('remote runtime client E2EE framing', () => {
  it('authenticates a current host with v2, keeps capabilities, and remembers it', async () => {
    const host = await startHost('current')

    await expect(ping(host)).resolves.toBe('pong')
    await expect(ping(host)).resolves.toBe('pong')

    expect(host.authFramings).toEqual(['v2', 'v2'])
    expect(host.capabilities[0]).toContain('test.capability.v1')
    expect(latchedHosts()).toEqual([host.connection.hostPublicKeyB64])
    // Long-lived sockets now open with v2 as well.
    expect(createRemoteRuntimeClientHandshake(host.connection.hostPublicKeyB64).framing).toBe('v2')
  })

  it('uses AES after sealed status and rolls back to original v2 without replaying a request', async () => {
    const serverKeys = nacl.box.keyPair()
    const current = await startHost('current-aes', serverKeys)
    await expect(
      sendRemoteRuntimeRequest(current.connection, 'status.get', {}, 5_000)
    ).resolves.toMatchObject({ ok: true })
    await expect(ping(current)).resolves.toBe('pong')
    expect(current.hellos).toEqual(['base-v2', 'aes-offer'])
    expect(current.authFramings).toEqual(['v2', 'v2'])

    const rolledBack = await startHost('current-before-aes', serverKeys)
    await expect(ping(rolledBack)).resolves.toBe('pong')
    expect(rolledBack.hellos).toEqual(['aes-offer', 'base-v2'])
    expect(rolledBack.authFramings).toEqual(['v2'])
    expect(rolledBack.requests).toEqual(['status.ping over v2'])
    expect(latchedHosts()).toEqual([current.connection.hostPublicKeyB64])
  })

  it.each([RemoteRuntimeRequestConnection, RemoteRuntimeSharedControlConnection])(
    'redials a rolled-back %s socket before sending credentials or RPC',
    async (Connection) => {
      const serverKeys = nacl.box.keyPair()
      const current = await startHost('current-aes', serverKeys)
      const seed = new Connection(current.connection)
      try {
        await expect(seed.request('status.get', {}, 5_000)).resolves.toMatchObject({ ok: true })
      } finally {
        seed.close()
      }
      const rolledBack = await startHost('current-before-aes', serverKeys)
      const connection = new Connection(rolledBack.connection)
      try {
        await expect(connection.request('status.ping', undefined, 5_000)).resolves.toMatchObject({
          ok: true,
          result: 'pong'
        })
        expect(rolledBack.hellos).toEqual(['aes-offer', 'base-v2'])
        expect(rolledBack.authFramings).toEqual(['v2'])
        expect(rolledBack.requests).toEqual(['status.ping over v2'])
      } finally {
        connection.close()
      }
    }
  )

  it('falls back to legacy for a host from before v2 without failing the request', async () => {
    const host = await startHost('pre-v2')

    await expect(ping(host)).resolves.toBe('pong')
    await expect(ping(host)).resolves.toBe('pong')

    expect(host.authFramings).toEqual(['legacy', 'legacy'])
    expect(host.capabilities[0]).toContain('test.capability.v1')
    expect(createRemoteRuntimeClientHandshake(host.connection.hostPublicKeyB64).framing).toBe(
      'legacy'
    )
  })

  it('falls back to legacy for a v2 host that refuses capabilities on token auth', async () => {
    const host = await startHost('v2-without-token-capabilities')

    await expect(ping(host)).resolves.toBe('pong')

    expect(host.authFramings).toEqual(['legacy'])
    expect(host.capabilities[0]).toContain('test.capability.v1')
  })

  it('keeps a latched host working over legacy once the host itself shows it was downgraded', async () => {
    const keyPair = nacl.box.keyPair()
    const current = await startHost('current', keyPair)
    await expect(ping(current)).resolves.toBe('pong')
    await current.close()

    const downgraded = await startHost('pre-v2', keyPair)
    await expect(ping(downgraded)).resolves.toBe('pong')

    expect(downgraded.requests).toEqual(['status.get over legacy', 'status.ping over legacy'])
    expect(latchedHosts()).toEqual([])
  })

  it('keeps a witnessed exception after an older write but sends no legacy credential under a held scope', async () => {
    const approved = await startHost('pre-v2')
    const held = await startHost('pre-v2')
    const current = await startHost('current')
    const file = join(userDataPath, REMOTE_RUNTIME_E2EE_V2_HOSTS_FILENAME)
    const receipt = `${file}.fail-closed`
    const v1 = {
      version: 1,
      hosts: [current.connection.hostPublicKeyB64],
      failClosed: true,
      released: []
    }
    writeSecureJsonFile(receipt, v1)
    writeSecureJsonFile(file, v1)
    await expect(ping(approved)).resolves.toBe('pong')
    expect(approved.requests).toEqual(['status.get over legacy', 'status.ping over legacy'])

    writeSecureJsonFile(file, { version: 1, hosts: [] })
    configureRemoteRuntimeE2EEV2HostLatch(null)
    configureRemoteRuntimeE2EEV2HostLatch(userDataPath)
    await expect(ping(approved)).resolves.toBe('pong')
    expect(approved.requests).toEqual([
      'status.get over legacy',
      'status.ping over legacy',
      'status.ping over legacy'
    ])
    expect(createRemoteRuntimeClientHandshake(current.connection.hostPublicKeyB64).framing).toBe(
      'v2'
    )

    // The historical projection cannot become the authority for a new exception.
    writeSecureJsonFile(file, { ...v1, released: [held.connection.hostPublicKeyB64] })
    await expect(ping(held)).rejects.toMatchObject({
      message: expect.stringContaining('Update Quirky on that host')
    })
    expect(held.hellos).toEqual(['base-v2'])
    expect(held.framesAfterHello).toBe(0)
    expect(held.authFramings).toEqual([])
    expect(held.requests).toEqual([])
    await expect(ping(current)).resolves.toBe('pong')
    expect(current.authFramings).toEqual(['v2'])
  })

  it('sends no credential when the authorized status check becomes stale before ready', async () => {
    const keyPair = nacl.box.keyPair()
    const current = await startHost('current', keyPair)
    await expect(ping(current)).resolves.toBe('pong')
    const downgraded = await startHost('pre-v2', keyPair, () => {
      writeSecureJsonFile(join(userDataPath, REMOTE_RUNTIME_E2EE_V2_HOSTS_FILENAME), {
        version: 1,
        hosts: [],
        failClosed: true,
        released: [current.connection.hostPublicKeyB64]
      })
    })

    await expect(ping(downgraded)).rejects.toMatchObject({
      message: expect.stringContaining('Update Quirky on that host')
    })
    expect(downgraded.hellos).toEqual(['base-v2', 'legacy'])
    expect(downgraded.framesAfterHello).toBe(0)
    expect(downgraded.authFramings).toEqual([])
    expect(downgraded.requests).toEqual([])
  })

  it('never sends a request over legacy to a latched host when v2 is refused on the path', async () => {
    const keyPair = nacl.box.keyPair()
    const current = await startHost('current', keyPair)
    await expect(ping(current)).resolves.toBe('pong')
    await current.close()

    const blocked = await startHost('current-behind-v2-blocker', keyPair)
    await expect(ping(blocked)).rejects.toMatchObject({
      closeCode: 4001,
      message: expect.stringContaining('Update Quirky on that host')
    })

    // Only the read-only status check reached the host over legacy; it proved the host is current.
    expect(blocked.requests).toEqual(['status.get over legacy'])
    expect(latchedHosts()).toEqual([current.connection.hostPublicKeyB64])
  })

  it('latches a host whose status over the legacy redial advertises v2, so a later refusal is not redialed', async () => {
    const host = await startHost('current-behind-v2-blocker')

    const status = await sendRemoteRuntimeRequest(host.connection, 'status.get', undefined, 5_000)
    expect(status.ok).toBe(true)
    expect(latchedHosts()).toEqual([host.connection.hostPublicKeyB64])

    await expect(ping(host)).rejects.toMatchObject({
      message: expect.stringContaining('Update Quirky on that host')
    })
    expect(host.requests).toEqual(['status.get over legacy', 'status.get over legacy'])
  })

  it('refuses a v2 device over legacy with a sealed verdict that latches the host for later sockets', async () => {
    const host = await startHost('current-v2-device')
    const errors: unknown[] = []

    const subscription = await subscribeRemoteRuntimeRequest(
      host.connection,
      'test.output',
      {},
      5_000,
      { onResponse: () => {}, onError: (error) => errors.push(error) }
    ).catch((error: unknown) => {
      errors.push(error)
      return null
    })
    await vi.waitFor(() => expect(errors).toHaveLength(1))
    subscription?.close()

    expect(errors[0]).toMatchObject({
      code: 'remote_runtime_unavailable',
      message: expect.stringContaining('requires E2EE v2')
    })
    expect(host.authFramings).toEqual([])
    expect(latchedHosts()).toEqual([host.connection.hostPublicKeyB64])
    await expect(ping(host)).resolves.toBe('pong')
    expect(host.authFramings).toEqual(['v2'])
  })

  it('tells a pooled request that a v2 device must use v2, then reaches the host over v2', async () => {
    const host = await startHost('current-v2-device')
    const refused = new RemoteRuntimeRequestConnection(host.connection)
    try {
      await expect(refused.request('status.ping', undefined, 5_000)).rejects.toMatchObject({
        code: 'remote_runtime_unavailable',
        message: expect.stringContaining('requires E2EE v2')
      })
    } finally {
      refused.close()
    }
    expect(host.requests).toEqual([])
    expect(latchedHosts()).toEqual([host.connection.hostPublicKeyB64])

    const retried = new RemoteRuntimeRequestConnection(host.connection)
    try {
      await expect(retried.request('status.ping', undefined, 5_000)).resolves.toMatchObject({
        ok: true,
        result: 'pong'
      })
    } finally {
      retried.close()
    }
    expect(host.requests).toEqual(['status.ping over v2'])
  })

  it('tells a passthrough socket that a v2 device must use v2 and sends no request', async () => {
    const host = await startHost('current-v2-device')

    await expect(
      openRemoteRuntimePassthroughSocket(
        host.connection,
        [],
        { onText: () => {}, onBinary: () => {}, onClose: () => {} },
        { timeoutMs: 5_000 }
      )
    ).rejects.toMatchObject({
      code: 'remote_runtime_unavailable',
      message: expect.stringContaining('requires E2EE v2')
    })
    expect(host.requests).toEqual([])
    expect(latchedHosts()).toEqual([host.connection.hostPublicKeyB64])
  })

  it('opens a first subscription to a v2-only host without a preliminary status dial', async () => {
    const host = await startHost('current-strict')
    const reply = Promise.withResolvers<unknown>()
    const stream = await subscribeRemoteRuntimeRequest(host.connection, 'test.output', {}, 5_000, {
      onResponse: (frame) => reply.resolve(frame.ok && frame.result),
      onError: reply.reject
    })
    try {
      await expect(reply.promise).resolves.toBe(TERMINAL_OUTPUT.toString())
      expect(host.requests).toEqual(['test.output over v2'])
      expect(latchedHosts()).toEqual([host.connection.hostPublicKeyB64])
    } finally {
      stream.close()
    }
  })

  it.each([RemoteRuntimeRequestConnection, RemoteRuntimeSharedControlConnection])(
    'opens a first %s request to a v2-only host without prior authentication',
    async (Connection) => {
      const host = await startHost('current-strict')
      const connection = new Connection(host.connection)
      try {
        await expect(connection.request('status.ping', undefined, 5_000)).resolves.toMatchObject({
          ok: true,
          result: 'pong'
        })
        expect(host.requests).toEqual(['status.ping over v2'])
      } finally {
        connection.close()
      }
    }
  )

  it('opens a first passthrough request to a v2-only host without prior authentication', async () => {
    const host = await startHost('current-strict')
    const reply = Promise.withResolvers<unknown>()
    const connection = await openRemoteRuntimePassthroughSocket(
      host.connection,
      [],
      {
        onText: (plaintext) => reply.resolve(JSON.parse(plaintext)),
        onBinary: () => {},
        onClose: reply.reject
      },
      { timeoutMs: 5_000 }
    )
    try {
      expect(
        connection.send(
          JSON.stringify({
            id: 'ping',
            method: 'status.ping',
            deviceToken: host.connection.credential.deviceToken
          })
        )
      ).toBe(true)
      await expect(reply.promise).resolves.toMatchObject({ id: 'ping', ok: true, result: 'pong' })
      expect(host.requests).toEqual(['status.ping over v2'])
    } finally {
      connection.close()
    }
  })

  it('reads compressed text and terminal frames from a v2 host on one-shot and stream sockets', async () => {
    const host = await startHost('current')
    await expect(ping(host)).resolves.toBe('pong')
    expect(host.capabilities[0]).toContain(COMPRESSED_FRAMES_CLIENT_CAPABILITY)

    const response = await sendRemoteRuntimeRequest(
      host.connection,
      'test.output',
      undefined,
      5_000
    )
    expect(response).toMatchObject({ ok: true, result: TERMINAL_OUTPUT.toString() })

    const received: unknown[] = []
    const subscription = await subscribeRemoteRuntimeRequest(
      host.connection,
      'test.output',
      {},
      5_000,
      {
        onResponse: (frame) => received.push(frame.ok && frame.result),
        onBinary: (bytes) => received.push(Buffer.from(bytes).toString()),
        onError: (error) => received.push(error)
      }
    )
    await vi.waitFor(() => expect(received).toHaveLength(2))
    subscription.close()
    // In send order: the response, then the terminal frame, each as the host sent it.
    expect(received).toEqual([TERMINAL_OUTPUT.toString(), TERMINAL_OUTPUT.toString()])
    expect(host.requests).toContain('test.output over v2')
  })

  it('reports an authentic binary payload on a one-shot socket as unexpected, not undecryptable', async () => {
    const host = await startHost('current')

    await expect(
      sendRemoteRuntimeRequest(host.connection, 'test.binary', undefined, 5_000)
    ).rejects.toMatchObject({
      code: 'invalid_runtime_response',
      message: 'Remote Quirky runtime returned an unexpected binary frame.'
    })
  })
})
