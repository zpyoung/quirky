import { createServer, type Server } from 'node:http'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebSocketServer } from 'ws'
import { encodePairingOffer, type PairingOffer } from '../../shared/pairing'
import type { RuntimeStatus } from '../../shared/runtime-types'
import {
  decrypt,
  deriveSharedKey,
  encrypt,
  generateKeyPair,
  publicKeyToBase64
} from '../../shared/e2ee-crypto'
import { COMPRESSED_FRAMES_CLIENT_CAPABILITY } from '../../shared/paired-e2ee-compressed-frame'
import { PUBLIC_CLI_RUNTIME_CAPABILITY } from '../../shared/public-cli-runtime-capabilities'
import { RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY } from '../../shared/runtime-rpc-staged-reply'
import { RuntimeClient } from './client'
import { launchQuirkyApp } from './launch'
import { addEnvironmentFromPairingCode } from './environments'
import { RuntimeClientError } from './types'
import {
  MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
  RUNTIME_PROTOCOL_VERSION,
  STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY
} from '../../shared/protocol-version'
import { AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY } from '../../shared/agent-session-current-requests-capability'
import { TERMINAL_QUICK_COMMAND_LAUNCH_OPTIONS_CAPABILITY } from '../../shared/terminal-quick-command-capabilities'
import {
  WORKTREE_CLI_SETUP_APPROVAL_RUNTIME_CAPABILITY,
  WORKTREE_CREATE_REPLAY_RUNTIME_CAPABILITY
} from '../../shared/worktree-runtime-capabilities'

vi.mock('./launch', () => ({
  launchQuirkyApp: vi.fn()
}))

type TestRuntime = {
  endpoint: string
  publicKeyB64: string
  deviceToken: string
  authFrames: Record<string, unknown>[]
  requestMethods: string[]
  eventRequests: Record<string, unknown>[]
  connectionCount: () => number
  close: () => Promise<void>
}

describe('CLI remote WebSocket transport', () => {
  const servers: TestRuntime[] = []

  afterEach(async () => {
    vi.mocked(launchQuirkyApp).mockClear()
    vi.unstubAllEnvs()
    await Promise.all(servers.splice(0).map((server) => server.close()))
  })

  it('calls a remote runtime through a mobile pairing offer', async () => {
    const runtime = await startTestRuntime('runtime-ws-1')
    servers.push(runtime)

    const pairingUrl = encodePairingOffer({
      v: 2,
      endpoint: runtime.endpoint,
      deviceToken: runtime.deviceToken,
      publicKeyB64: runtime.publicKeyB64
    })
    const client = new RuntimeClient('/tmp/unused', 5_000, pairingUrl)
    const response = await client.call<{ runtimeId: string }>('status.get')

    expect(response.ok).toBe(true)
    expect(response.result.runtimeId).toBe('runtime-ws-1')
    expect(runtime.authFrames).toContainEqual(
      expect.objectContaining({
        clientCapabilities: expect.arrayContaining([
          TERMINAL_QUICK_COMMAND_LAUNCH_OPTIONS_CAPABILITY
        ])
      })
    )
  })

  it('advertises compressed frames, structured chat, current requests, and staged one-shot replies', async () => {
    vi.stubEnv('QUIRKY_DISABLE_MOBILE_COMPRESSED_FRAMES', '0')
    const runtime = await startTestRuntime('runtime-ws-chat')
    servers.push(runtime)
    const client = new RuntimeClient(
      '/tmp/unused',
      5_000,
      encodePairingOffer({
        v: 2,
        endpoint: runtime.endpoint,
        deviceToken: runtime.deviceToken,
        publicKeyB64: runtime.publicKeyB64
      })
    )

    await client.call('status.get')

    const advertised = runtime.authFrames.flatMap((frame) =>
      Array.isArray(frame.clientCapabilities) ? frame.clientCapabilities : []
    )
    expect(advertised).toContain(STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY)
    expect(advertised).toContain(AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY)
    expect(advertised).toContain(COMPRESSED_FRAMES_CLIENT_CAPABILITY)
    expect(
      advertised.filter((capability) => capability === RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY)
    ).toEqual([RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY])
  })

  it('refuses a public call to a remote runtime without public-cli.v1 and sends nothing', async () => {
    const runtime = await startTestRuntime('runtime-ws-old', { capabilities: [] })
    servers.push(runtime)
    const client = new RuntimeClient(
      '/tmp/unused',
      5_000,
      encodePairingOffer({
        v: 2,
        endpoint: runtime.endpoint,
        deviceToken: runtime.deviceToken,
        publicKeyB64: runtime.publicKeyB64
      })
    )

    await expect(
      client.call(
        'files.delete',
        { worktree: 'w', relativePath: 'a.txt' },
        { publicContract: true }
      )
    ).rejects.toMatchObject({ code: 'capability_unsupported' })
    await expect(
      client.stream('events.subscribe', {}, () => {}, { publicContract: true })
    ).rejects.toMatchObject({ code: 'capability_unsupported' })

    expect(runtime.requestMethods).toEqual(['status.get'])
  })

  it('sends public fields only on opted-in paired streams', async () => {
    const runtime = await startTestRuntime('runtime-ws-events', {
      capabilities: [PUBLIC_CLI_RUNTIME_CAPABILITY]
    })
    servers.push(runtime)
    const client = new RuntimeClient(
      '/tmp/unused',
      5_000,
      encodePairingOffer({
        v: 2,
        endpoint: runtime.endpoint,
        deviceToken: runtime.deviceToken,
        publicKeyB64: runtime.publicKeyB64
      })
    )
    const caller = { worktreeId: 'workspace-1' }
    const onFrame = vi.fn()
    await client.stream('events.subscribe', { after: 4 }, onFrame, {
      publicContract: true,
      caller,
      timeoutMs: 5_000
    })
    await client.stream('events.subscribe', {}, onFrame, { timeoutMs: 5_000 })

    expect(runtime.requestMethods).toEqual(['status.get', 'events.subscribe', 'events.subscribe'])
    expect(runtime.eventRequests[0]).toMatchObject({
      publicContract: 1,
      caller,
      params: { after: 4 }
    })
    expect(runtime.eventRequests[1]).not.toHaveProperty('publicContract')
    expect(runtime.eventRequests[1]).not.toHaveProperty('caller')
    expect(onFrame.mock.calls).toEqual([[{ type: 'ready' }], [{ type: 'ready' }]])
  })

  it('rejects malformed remote pairing codes before local runtime lookup', () => {
    expect(() => new RuntimeClient('/tmp/unused', 5_000, 'not-a-pairing-code')).toThrow(
      RuntimeClientError
    )
  })

  it('accepts a bare pairing payload as well as the quirky URL wrapper', async () => {
    const runtime = await startTestRuntime('runtime-ws-2', {
      appVersion: '1.5.0',
      remoteUpdateSupport: {
        installMode: 'unsupported-headless-serve',
        automatic: false,
        reason: 'manual-service-update-required'
      },
      capabilities: ['updater.remote-control.v1'],
      degradations: [
        {
          code: 'browser_unavailable',
          capability: 'browser.headless.v1',
          message: 'Browser automation is unavailable.'
        }
      ]
    })
    servers.push(runtime)
    const offer: PairingOffer = {
      v: 2,
      endpoint: runtime.endpoint,
      deviceToken: runtime.deviceToken,
      publicKeyB64: runtime.publicKeyB64
    }
    const pairingUrl = encodePairingOffer(offer)
    const barePayload = new URLSearchParams(pairingUrl.slice(pairingUrl.indexOf('?') + 1)).get(
      'code'
    )!

    const client = new RuntimeClient('/tmp/unused', 5_000, barePayload)
    const status = await client.getCliStatus()

    expect(status.result.app).toEqual({ running: false, pid: null })
    expect(status.result.runtime.reachable).toBe(true)
    expect(status.result.runtime.runtimeId).toBe('runtime-ws-2')
    expect(status.result.runtime).toMatchObject({
      appVersion: '1.5.0',
      remoteUpdateSupport: { automatic: false, reason: 'manual-service-update-required' },
      capabilities: ['updater.remote-control.v1'],
      degradations: [expect.objectContaining({ code: 'browser_unavailable' })]
    })
  })

  it('does not launch a local desktop app for remote-paired open', async () => {
    const runtime = await startTestRuntime('runtime-remote-headless', {
      desktopWindowStatus: 'initializing'
    })
    servers.push(runtime)
    const client = new RuntimeClient(
      '/tmp/unused',
      5_000,
      encodePairingOffer({
        v: 2,
        endpoint: runtime.endpoint,
        deviceToken: runtime.deviceToken,
        publicKeyB64: runtime.publicKeyB64
      })
    )

    const status = await client.openQuirky()

    expect(status.result.app.desktopWindowStatus).toBe('initializing')
    expect(launchQuirkyApp).not.toHaveBeenCalled()
  })

  it('connects through a saved environment selector', async () => {
    const runtime = await startTestRuntime('runtime-env-1')
    servers.push(runtime)
    const userDataPath = mkdtempSync(join(tmpdir(), 'quirky-cli-env-'))
    addEnvironmentFromPairingCode(userDataPath, {
      name: 'remote-dev',
      pairingCode: encodePairingOffer({
        v: 2,
        endpoint: runtime.endpoint,
        deviceToken: runtime.deviceToken,
        publicKeyB64: runtime.publicKeyB64
      })
    })

    const client = new RuntimeClient(userDataPath, 5_000, null, 'remote-dev')
    const status = await client.getCliStatus()

    expect(status.result.app).toEqual({ running: false, pid: null })
    expect(status.result.runtime.reachable).toBe(true)
    expect(status.result.runtime.runtimeId).toBe('runtime-env-1')
  })

  it('blocks remote RPCs when the server protocol is too old', async () => {
    const runtime = await startTestRuntime('runtime-old', { runtimeProtocolVersion: 1 })
    servers.push(runtime)

    const client = new RuntimeClient(
      '/tmp/unused',
      5_000,
      encodePairingOffer({
        v: 2,
        endpoint: runtime.endpoint,
        deviceToken: runtime.deviceToken,
        publicKeyB64: runtime.publicKeyB64
      })
    )

    await expect(client.call('repo.list')).rejects.toMatchObject({
      code: 'incompatible_runtime',
      message: expect.stringContaining('server is too old')
    })
    expect(runtime.connectionCount()).toBe(1)
    expect(runtime.authFrames).toHaveLength(1)
    expect(runtime.requestMethods).toEqual(['status.get'])
  })

  it('preflights and dispatches through one authenticated connection', async () => {
    const runtime = await startTestRuntime('runtime-single-auth')
    servers.push(runtime)
    const client = new RuntimeClient(
      '/tmp/unused',
      5_000,
      encodePairingOffer({
        v: 2,
        endpoint: runtime.endpoint,
        deviceToken: runtime.deviceToken,
        publicKeyB64: runtime.publicKeyB64
      })
    )

    await expect(client.call('repo.list')).rejects.toMatchObject({ code: 'method_not_found' })

    expect(runtime.connectionCount()).toBe(1)
    expect(runtime.authFrames).toHaveLength(1)
    expect(runtime.requestMethods).toEqual(['status.get', 'repo.list'])
  })

  it.each([
    { capability: 'worktree.create-replay.v1', sendsReplay: false },
    { capability: WORKTREE_CREATE_REPLAY_RUNTIME_CAPABILITY, sendsReplay: true }
  ])('fences paired create recovery at $capability', async ({ capability, sendsReplay }) => {
    const runtime = await startTestRuntime('runtime-create-replay', {
      capabilities: [WORKTREE_CLI_SETUP_APPROVAL_RUNTIME_CAPABILITY, capability]
    })
    servers.push(runtime)
    const client = new RuntimeClient(
      '/tmp/unused',
      5_000,
      encodePairingOffer({
        v: 2,
        endpoint: runtime.endpoint,
        deviceToken: runtime.deviceToken,
        publicKeyB64: runtime.publicKeyB64
      })
    )
    await expect(client.call('repo.list')).rejects.toMatchObject({ code: 'method_not_found' })
    const params = { repo: 'id:repo', operationId: `${Date.now()}-${'0'.repeat(32)}` }
    await expect(client.call('worktree.createReplay', params)).rejects.toMatchObject({
      code: sendsReplay ? 'method_not_found' : 'incompatible_runtime'
    })
    expect(runtime.requestMethods).toEqual([
      'status.get',
      'repo.list',
      'status.get',
      ...(sendsReplay ? ['worktree.createReplay'] : [])
    ])
    expect(runtime.connectionCount()).toBe(2)
  })

  it('blocks orchestration mutations when a remote runtime lacks the contract capability', async () => {
    const runtime = await startTestRuntime('runtime-old-orchestration', { capabilities: [] })
    servers.push(runtime)
    const client = new RuntimeClient(
      '/tmp/unused',
      5_000,
      encodePairingOffer({
        v: 2,
        endpoint: runtime.endpoint,
        deviceToken: runtime.deviceToken,
        publicKeyB64: runtime.publicKeyB64
      })
    )

    await expect(client.call('orchestration.send', { subject: 'hello' })).rejects.toMatchObject({
      code: 'orchestration_migration_required',
      data: {
        reason: 'runtime_capability_missing',
        effectsApplied: false
      }
    })
  })
})

async function startTestRuntime(
  runtimeId: string,
  statusOverrides: {
    runtimeProtocolVersion?: number
    minCompatibleRuntimeClientVersion?: number
    desktopWindowStatus?: 'available' | 'openable' | 'initializing' | 'blocked'
    appVersion?: string
    remoteUpdateSupport?: {
      installMode: 'unsupported-headless-serve'
      automatic: false
      reason: 'manual-service-update-required'
    }
    capabilities?: string[]
    degradations?: RuntimeStatus['degradations']
  } = {}
): Promise<TestRuntime> {
  const serverKeyPair = generateKeyPair()
  const deviceToken = `token-${runtimeId}`
  const httpServer = createServer()
  const wss = new WebSocketServer({ server: httpServer })
  const authFrames: Record<string, unknown>[] = []
  const requestMethods: string[] = []
  const eventRequests: Record<string, unknown>[] = []
  let connectionCount = 0

  wss.on('connection', (ws) => {
    let sharedKey: Uint8Array | null = null
    let authenticated = false

    ws.on('message', (data) => {
      const frame = data.toString()
      if (!sharedKey) {
        const hello = JSON.parse(frame) as Record<string, unknown> & {
          type?: string
          publicKeyB64?: string
        }
        if (!hello.publicKeyB64) {
          // Legacy-only host: refuses a v2 hello the way hosts before v2 do.
          ws.close(4001, 'Invalid e2ee_hello')
          return
        }
        connectionCount += 1
        const clientPublicKey = Buffer.from(hello.publicKeyB64, 'base64')
        sharedKey = deriveSharedKey(serverKeyPair.secretKey, clientPublicKey)
        ws.send(JSON.stringify({ type: 'e2ee_ready' }))
        return
      }

      const plaintext = decrypt(frame, sharedKey)
      if (!plaintext) {
        ws.close(4003, 'decrypt failed')
        return
      }
      if (!authenticated) {
        const auth = JSON.parse(plaintext) as Record<string, unknown> & {
          type?: string
          deviceToken?: string
        }
        authFrames.push(auth)
        if (auth.type !== 'e2ee_auth' || auth.deviceToken !== deviceToken) {
          ws.send(encrypt(JSON.stringify({ type: 'e2ee_error' }), sharedKey))
          ws.close(4001, 'auth failed')
          return
        }
        authenticated = true
        ws.send(encrypt(JSON.stringify({ type: 'e2ee_authenticated' }), sharedKey))
        return
      }

      const request = JSON.parse(plaintext) as Record<string, unknown> & {
        id: string
        method: string
      }
      requestMethods.push(request.method)
      if (request.method === 'events.subscribe') {
        eventRequests.push(request)
        for (const type of ['ready', 'end']) {
          ws.send(
            encrypt(
              JSON.stringify({
                id: request.id,
                ok: true,
                streaming: true,
                result: { type },
                _meta: { runtimeId }
              }),
              sharedKey
            )
          )
        }
        return
      }
      const response =
        request.method === 'status.get'
          ? {
              id: request.id,
              ok: true,
              result: {
                runtimeId,
                rendererGraphEpoch: 1,
                graphStatus: 'ready',
                authoritativeWindowId: null,
                desktopWindowStatus: statusOverrides.desktopWindowStatus,
                liveTabCount: 0,
                liveLeafCount: 0,
                runtimeProtocolVersion:
                  statusOverrides.runtimeProtocolVersion ?? RUNTIME_PROTOCOL_VERSION,
                minCompatibleRuntimeClientVersion:
                  statusOverrides.minCompatibleRuntimeClientVersion ??
                  MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
                appVersion: statusOverrides.appVersion,
                remoteUpdateSupport: statusOverrides.remoteUpdateSupport,
                capabilities: statusOverrides.capabilities,
                degradations: statusOverrides.degradations
              },
              _meta: { runtimeId }
            }
          : {
              id: request.id,
              ok: false,
              error: { code: 'method_not_found', message: 'Unknown method' },
              _meta: { runtimeId }
            }
      ws.send(encrypt(JSON.stringify(response), sharedKey))
    })
  })

  await listen(httpServer)
  const address = httpServer.address()
  if (!address || typeof address === 'string') {
    throw new Error('Expected TCP test server')
  }

  return {
    endpoint: `ws://127.0.0.1:${address.port}`,
    publicKeyB64: publicKeyToBase64(serverKeyPair.publicKey),
    deviceToken,
    authFrames,
    requestMethods,
    eventRequests,
    connectionCount: () => connectionCount,
    close: async () => {
      await new Promise<void>((resolve) => {
        wss.close(() => resolve())
        for (const client of wss.clients) {
          client.close()
        }
      })
      await closeHttpServer(httpServer)
    }
  }
}

async function listen(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
}

async function closeHttpServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error)
        return
      }
      resolve()
    })
  })
}
