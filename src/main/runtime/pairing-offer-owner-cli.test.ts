import { randomBytes } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import WebSocket from 'ws'
import { generateKeyPair } from '../../shared/e2ee-crypto'
import { pairedRuntimeConnectionFromOffer } from '../../shared/paired-runtime-connection'
import { decodePairingOffer } from '../../shared/pairing'
import { EXCHANGE_PAIRING_TICKET_METHOD } from '../../shared/pairing-ticket-exchange-capability'
import { sendRemoteRuntimeRequest } from '../../shared/remote-runtime-client'
import { RemoteRuntimeSharedControlConnection } from '../../shared/remote-runtime-shared-control-connection'
import { devicePrincipalOf } from './device-principal'
import { DeviceRegistry } from './device-registry'
import { QuirkyRuntimeService } from './quirky-runtime'
import type { PairingCreateOfferParams } from '../../shared/pairing-create-offer-contract'
import { createOwnerPairingOffer } from './pairing-offer-requests'
import { QuirkyRuntimeRpcServer } from './runtime-rpc'
import {
  type AuthenticatedMobileWs,
  authenticateMobileWsSession,
  sendEncryptedWsRequest
} from './runtime-rpc-mobile-ws-test-harness'
import { PAIRING_METHODS } from './rpc/methods/pairing'
import { STATUS_METHODS } from './rpc/methods/status'

const profiles: string[] = []

afterEach(() => {
  for (const path of profiles.splice(0)) {
    rmSync(path, { recursive: true, force: true })
  }
})

function temporaryProfile(): string {
  const path = mkdtempSync(join(tmpdir(), 'quirky-owner-pairing-'))
  profiles.push(path)
  return path
}

function requestOffer(server: QuirkyRuntimeRpcServer, params: PairingCreateOfferParams) {
  return server['handleMessage'](
    JSON.stringify({
      id: 'req-pair',
      method: 'pairing.createOffer',
      authToken: server['authToken'],
      params
    })
  )
}

function serverWithRegistry(pinnedBindHost?: string): QuirkyRuntimeRpcServer {
  const userDataPath = temporaryProfile()
  const server = new QuirkyRuntimeRpcServer({
    runtime: new QuirkyRuntimeService(),
    userDataPath,
    methods: PAIRING_METHODS,
    enableWebSocket: false,
    pinnedBindHost
  })
  server['deviceRegistry'] = new DeviceRegistry(userDataPath)
  return server
}

describe('pairing.createOffer', () => {
  it('reaches the pairing service for the owner CLI on the local transport', async () => {
    const server = serverWithRegistry()
    const reply = await server['handleMessage'](
      JSON.stringify({
        id: 'req-pair',
        method: 'pairing.createOffer',
        authToken: server['authToken'],
        params: { scope: 'mobile', address: '100.64.1.20' }
      })
    )
    // No WebSocket listener in this server, so the service answers with a reason instead of an offer.
    expect(reply).toMatchObject({
      ok: true,
      result: { available: false, reason: 'websocket_unavailable' }
    })
  })

  it.each(['runtime', 'mobile'] as const)('is refused to a paired %s client', async (scope) => {
    const server = serverWithRegistry()
    const device = server['deviceRegistry']!.addDevice('client', scope)
    const replies: { ok: boolean }[] = []
    await server['handleWebSocketMessage'](
      JSON.stringify({
        id: 'req-pair',
        method: 'pairing.createOffer',
        deviceToken: device.token,
        params: { scope: 'mobile' }
      }),
      (response) => replies.push(JSON.parse(response)),
      () => {}
    )
    expect(replies[0]?.ok).toBe(false)
    expect(server['deviceRegistry']!.listDevices()).toHaveLength(1)
  })
})

describe('pairing.exchangeTicket over WebSocket', () => {
  it.each(['runtime', 'mobile'] as const)(
    'recovers a lost %s exchange reply and retires exactly the old socket generation',
    async (scope) => {
      const userDataPath = temporaryProfile()
      const server = new QuirkyRuntimeRpcServer({
        methods: [...PAIRING_METHODS, ...STATUS_METHODS],
        runtime: new QuirkyRuntimeService(),
        userDataPath,
        enableWebSocket: true,
        pinnedBindHost: '127.0.0.1',
        wsPort: 0
      })
      const registry = new DeviceRegistry(userDataPath)
      const keys = generateKeyPair()
      server['initializePairingIdentity'] = () => ({
        ok: true,
        deviceRegistry: registry,
        e2eeKeypair: { ...keys, publicKeyB64: Buffer.from(keys.publicKey).toString('base64') }
      })
      // Keep the fixture's credentials in memory; registry planning, admission and promotion are real.
      server['writeMetadata'] = () => {}
      const deviceToken = randomBytes(24).toString('hex')
      const unownedToken = randomBytes(24).toString('hex')
      const exchangeCommitted = new EventEmitter()
      registry['writer'].write = (_before, next, options) => {
        if (options?.durable && next.some((row) => row.exchangeToken === deviceToken)) {
          exchangeCommitted.emit('proposal')
        }
        return [...next]
      }

      let original: AuthenticatedMobileWs | undefined
      let recovering: RemoteRuntimeSharedControlConnection | undefined
      try {
        await server.start()
        const offer = server.createPairingOffer({
          scope,
          address: '127.0.0.1',
          reach: 'this-computer',
          retireUnexchangedTicket: true
        })
        if (!offer.available) {
          throw new Error('missing loopback fixture offer')
        }
        const code = decodePairingOffer(offer.pairingUrl)
        const ticket = pairedRuntimeConnectionFromOffer(code)
        if (
          ticket.endpoint !== server.getWebSocketEndpoint() ||
          new URL(ticket.endpoint).hostname !== '127.0.0.1'
        ) {
          throw new Error('expected loopback fixture listener')
        }
        const { deviceId } = offer
        const withToken = (token: string) => ({
          ...ticket,
          credential: { kind: 'token' as const, deviceToken: token }
        })
        const params = { deviceToken }
        const status = { ok: true, result: { pairedDeviceId: deviceId, deviceScope: scope } }
        const exchange = EXCHANGE_PAIRING_TICKET_METHOD

        await expect(
          sendRemoteRuntimeRequest(withToken(unownedToken), exchange, params, 5_000)
        ).rejects.toMatchObject({ code: 'unauthorized' })
        await expect(
          server['handleMessage'](
            JSON.stringify({
              id: 'owner',
              method: exchange,
              authToken: server['authToken'],
              params
            })
          )
        ).resolves.toMatchObject({
          ok: false,
          error: { code: 'runtime_error', message: 'pairing_ticket_exchange_unavailable' }
        })
        expect(registry.getDevice(deviceId)?.exchangeToken === undefined).toBe(true)

        original = await authenticateMobileWsSession(offer.pairingUrl)
        const initial = registry.getDevice(deviceId)
        if (!initial) {
          throw new Error('missing admitted fixture row')
        }
        const principal = devicePrincipalOf(initial)
        expect(principal.credentialRevision).toBe(0)

        // Pause reads before proposing, then drop the socket after the write but before receipt.
        original.ws.pause()
        const committed = once(exchangeCommitted, 'proposal', {
          signal: AbortSignal.timeout(3_000)
        })
        sendEncryptedWsRequest(original, { id: 'lost', method: exchange, params })
        await committed
        original.ws.terminate()

        recovering = new RemoteRuntimeSharedControlConnection(ticket)
        await expect(recovering.request('status.get', undefined, 5_000)).resolves.toMatchObject(
          status
        )
        const socketGeneration = recovering.socketGeneration.peek()
        await expect(recovering.request(exchange, params, 5_000)).resolves.toMatchObject({
          ok: true,
          result: { deviceId }
        })
        await expect(
          recovering.request('pairing.createOffer', { scope }, 5_000)
        ).resolves.toMatchObject({ ok: false, error: { code: 'forbidden' } })
        const pending = registry.getDevice(deviceId)
        expect(pending?.token === code.deviceToken && pending.exchangeToken === deviceToken).toBe(
          true
        )
        expect(pending?.credentialRevision ?? 0).toBe(0)

        await expect(
          sendRemoteRuntimeRequest(withToken(deviceToken), 'status.get', undefined, 5_000)
        ).resolves.toMatchObject(status)
        const promoted = registry.getDevice(deviceId)
        if (!promoted) {
          throw new Error('missing promoted fixture row')
        }
        const replacement = devicePrincipalOf(promoted)
        expect(replacement.credentialRevision).toBe(1)
        expect(replacement.callerFingerprint === principal.callerFingerprint).toBe(true)
        expect(
          promoted.token === deviceToken &&
            promoted.ticket === undefined &&
            promoted.exchangeToken === undefined
        ).toBe(true)
        expect(registry.listDevices().map((row) => row.deviceId)).toEqual([deviceId])

        await expect(recovering.request('status.get', undefined, 5_000)).resolves.toMatchObject({
          ok: false,
          error: { code: 'unauthorized' }
        })
        expect(recovering.socketGeneration.peek()).toBe(socketGeneration)
        await expect(
          sendRemoteRuntimeRequest(ticket, 'status.get', undefined, 5_000)
        ).rejects.toMatchObject({ code: 'unauthorized' })
      } finally {
        original?.ws.terminate()
        recovering?.close()
        await server.stop()
      }
    }
  )
})

describe('owner pairing offers', () => {
  function pairingServer(pinnedBindHost?: string) {
    const server = serverWithRegistry(pinnedBindHost)
    vi.spyOn(server, 'getE2EEPublicKey').mockReturnValue(Buffer.alloc(32).toString('base64'))
    vi.spyOn(server, 'getWebSocketEndpoint').mockImplementation(
      () => `ws://${server['resolveInitialWebSocketBindHost']()}:6778`
    )
    const widen = vi
      .spyOn(server, 'ensureNetworkExposure')
      .mockRejectedValue(new Error('unexpected rebind'))
    return { server, widen }
  }

  it.each(['runtime', 'mobile'] as const)(
    'defaults an older %s caller to loopback and records no restart widening',
    async (scope) => {
      const { server, widen } = pairingServer()
      const reply = await requestOffer(server, { scope })
      expect(reply).toMatchObject({
        ok: true,
        result: { available: true, endpoint: 'ws://127.0.0.1:6778', scope }
      })
      const registry = server.getDeviceRegistry()
      const device = registry?.listDevices()[0]
      expect(device).toMatchObject({ scope, pairingReach: 'this-computer' })
      if (!device) {
        throw new Error('missing paired fixture device')
      }
      expect(device.offerExpiresAt).toBe(
        device.pairedAt + (scope === 'mobile' ? 600_000 : 3_600_000)
      )
      expect(device.retireUnexchangedTicket).toBe(true)
      registry?.updateLastSeen(device.deviceId)
      expect(server['resolveInitialWebSocketBindHost']()).toBe('127.0.0.1')
      expect(widen).not.toHaveBeenCalled()
    }
  )

  it.each([
    ['runtime', '100.64.1.20', 'network_pairing_unavailable'],
    ['mobile', '100.64.1.20', 'network_pairing_unavailable'],
    ['runtime', 'wss://tunnel.example.test/quirky', 'network_pairing_unavailable'],
    ['runtime', '127.attacker.example.test', 'network_pairing_unavailable'],
    ['runtime', 'ws://0.0.0.0:6778', 'invalid_advertised_endpoint'],
    ['mobile', 'ws://host.example.test:0', 'invalid_advertised_endpoint'],
    ['runtime', '   ', 'invalid_advertised_endpoint']
  ] as const)(
    'refuses %s address %s without touching the listener or grants',
    async (scope, address, reason) => {
      const { server, widen } = pairingServer()
      await expect(requestOffer(server, { scope, address, rotate: true })).resolves.toMatchObject({
        ok: true,
        result: { available: false, reason }
      })
      expect(server.getDeviceRegistry()?.listDevices()).toEqual([])
      expect(widen).not.toHaveBeenCalled()
    }
  )

  it('uses an explicitly pinned existing network bind without widening it', async () => {
    const { server, widen } = pairingServer('192.0.2.10')
    await expect(
      requestOffer(server, { scope: 'runtime', preserveListener: true, grantDesktopControl: true })
    ).resolves.toMatchObject({
      ok: true,
      result: { available: true, endpoint: 'ws://192.0.2.10:6778' }
    })
    expect(server.getDeviceRegistry()?.listDevices()).toEqual([
      expect.objectContaining({ pairingReach: 'network', grants: ['desktop-control'] })
    ])
    expect(widen).not.toHaveBeenCalled()
  })

  it('does not reissue a pending network credential as a loopback-only offer', async () => {
    const { server, widen } = pairingServer()
    const registry = server.getDeviceRegistry()
    if (!registry) {
      throw new Error('missing fixture registry')
    }
    const pending = registry.getOrCreatePendingDevice(
      'Unscanned network offer',
      'runtime',
      'network',
      [],
      3_600_000,
      true
    )
    const local = await createOwnerPairingOffer(server, { scope: 'runtime' })
    if (!local.available) {
      throw new Error(local.guidance)
    }
    expect(local.deviceId).not.toBe(pending.deviceId)
    expect(registry.getDevice(pending.deviceId)).toMatchObject({ pairingReach: 'network' })
    registry.updateLastSeen(local.deviceId)
    expect(server['resolveInitialWebSocketBindHost']()).toBe('127.0.0.1')
    expect(widen).not.toHaveBeenCalled()
  })

  it('keeps deliberate desktop mobile LAN opt-in but refuses malformed endpoints first', async () => {
    const { server, widen } = pairingServer()
    await expect(
      server.createMobilePairingOffer({ address: '0.0.0.0', rotate: true })
    ).resolves.toMatchObject({
      available: false,
      reason: 'invalid_advertised_endpoint'
    })
    expect(server.getDeviceRegistry()?.listDevices()).toEqual([])
    expect(widen).not.toHaveBeenCalled()
    // The explicit UI action owns the existing bind change; no listener is started here.
    widen.mockImplementation(async () => {
      vi.spyOn(server, 'getWebSocketEndpoint').mockReturnValue('ws://0.0.0.0:6778')
    })
    await expect(server.createMobilePairingOffer({ address: '192.0.2.10' })).resolves.toMatchObject(
      {
        available: true,
        endpoint: 'ws://192.0.2.10:6778'
      }
    )
    expect(server.getDeviceRegistry()?.listDevices()).toEqual([
      expect.objectContaining({ scope: 'mobile', pairingReach: 'network' })
    ])
    expect(widen).toHaveBeenCalledOnce()
  })

  it('keeps an authenticated network opt-in and issues an off-host link on its existing listener', async () => {
    const { server, widen } = pairingServer()
    const registry = server.getDeviceRegistry()
    if (!registry) {
      throw new Error('missing fixture registry')
    }
    const incumbent = registry.getOrCreatePendingDevice(
      'Connected LAN device',
      'runtime',
      'network'
    )
    registry.updateLastSeen(incumbent.deviceId)
    expect(server['resolveInitialWebSocketBindHost']()).toBe('0.0.0.0')

    await expect(
      requestOffer(server, { scope: 'runtime', address: '192.0.2.10', ttlSeconds: 7200 })
    ).resolves.toMatchObject({
      ok: true,
      result: { available: true, endpoint: 'ws://192.0.2.10:6778' }
    })
    const networkOffer = registry
      .listDevices()
      .find((device) => device.deviceId !== incumbent.deviceId)
    if (!networkOffer) {
      throw new Error('missing network fixture offer')
    }
    expect(networkOffer).toMatchObject({
      pairingReach: 'network',
      offerExpiresAt: networkOffer.pairedAt + 7_200_000,
      retireUnexchangedTicket: true
    })
    expect(registry.getDevice(incumbent.deviceId)).toMatchObject({ pairingReach: 'network' })
    expect(widen).not.toHaveBeenCalled()
  })

  it('keeps an open loopback socket through off-host refusal and local offer rotation', async () => {
    const server = new QuirkyRuntimeRpcServer({
      methods: PAIRING_METHODS,
      runtime: new QuirkyRuntimeService(),
      userDataPath: temporaryProfile(),
      enableWebSocket: true,
      pinnedBindHost: '127.0.0.1',
      wsPort: 0
    })
    const widen = vi
      .spyOn(server, 'ensureNetworkExposure')
      .mockRejectedValue(new Error('unexpected rebind'))
    let socket: WebSocket | undefined
    try {
      await server.start()
      const endpoint = server.getWebSocketEndpoint()
      if (!endpoint || new URL(endpoint).hostname !== '127.0.0.1') {
        throw new Error('expected loopback fixture listener')
      }
      socket = new WebSocket(endpoint)
      await once(socket, 'open')
      await expect(
        requestOffer(server, { scope: 'runtime', address: '192.0.2.10', rotate: true })
      ).resolves.toMatchObject({ ok: true, result: { available: false } })
      expect(server.getDeviceRegistry()?.listDevices()).toEqual([])
      await expect(
        createOwnerPairingOffer(server, {
          scope: 'runtime',
          address: '127.0.0.1',
          rotate: true,
          preserveListener: true
        })
      ).resolves.toMatchObject({ available: true, endpoint })
      expect(server.getWebSocketEndpoint()).toBe(endpoint)
      expect(socket.readyState).toBe(WebSocket.OPEN)
      expect(widen).not.toHaveBeenCalled()
    } finally {
      socket?.terminate()
      await server.stop()
    }
  })
})
