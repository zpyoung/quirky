import { randomBytes } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { generateKeyPair } from '../../shared/e2ee-crypto'
import { pairedRuntimeConnectionFromOffer } from '../../shared/paired-runtime-connection'
import { decodePairingOffer } from '../../shared/pairing'
import { EXCHANGE_PAIRING_TICKET_METHOD } from '../../shared/pairing-ticket-exchange-capability'
import { sendRemoteRuntimeRequest } from '../../shared/remote-runtime-client'
import { RemoteRuntimeSharedControlConnection } from '../../shared/remote-runtime-shared-control-connection'
import { devicePrincipalOf } from './device-principal'
import { DeviceRegistry } from './device-registry'
import { QuirkyRuntimeService } from './quirky-runtime'
import { createOwnerPairingOffer, type PairingOfferServer } from './pairing-offer-requests'
import { QuirkyRuntimeRpcServer } from './runtime-rpc'
import { PAIRING_METHODS } from './rpc/methods/pairing'
import { STATUS_METHODS } from './rpc/methods/status'
import {
  type AuthenticatedMobileWs,
  authenticateMobileWsSession,
  sendEncryptedWsRequest
} from './runtime-rpc-mobile-ws-test-harness'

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

function serverWithRegistry(): QuirkyRuntimeRpcServer {
  const userDataPath = temporaryProfile()
  const server = new QuirkyRuntimeRpcServer({
    runtime: new QuirkyRuntimeService(),
    userDataPath,
    enableWebSocket: false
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
  function fakeServer(): PairingOfferServer {
    const available = {
      available: true as const,
      pairingUrl: 'quirky://pair#offer',
      endpoint: 'ws://100.64.1.20:6778',
      deviceId: 'd1',
      webClientUrl: null,
      offerExpiresAt: null
    }
    return {
      getNetworkExposureBindHost: () => '0.0.0.0',
      ensureNetworkExposure: vi.fn(async () => {}),
      createPairingOffer: vi.fn(() => available),
      createMobilePairingOffer: vi.fn(async () => available)
    }
  }

  it('grants desktop control only when asked, and widens before advertising', async () => {
    const server = fakeServer()
    await createOwnerPairingOffer(server, {
      scope: 'runtime',
      address: '100.64.1.20',
      grantDesktopControl: true
    })
    expect(server.ensureNetworkExposure).toHaveBeenCalled()
    expect(server.createPairingOffer).toHaveBeenCalledWith(
      expect.objectContaining({ scope: 'runtime', grants: ['desktop-control'], reach: 'network' })
    )
  })

  it('reports a failed widening instead of advertising an unreachable address', async () => {
    const server = fakeServer()
    server.ensureNetworkExposure = vi.fn(async () => {
      throw new Error('bind failed')
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(
      await createOwnerPairingOffer(server, { scope: 'runtime', address: '100.64.1.20' })
    ).toMatchObject({ available: false, reason: 'network_exposure_failed' })
    expect(server.createPairingOffer).not.toHaveBeenCalled()
  })

  it('mints expiring, single-use codes by default and honours --ttl', async () => {
    const server = fakeServer()
    await createOwnerPairingOffer(server, { scope: 'runtime', address: '100.64.1.20' })
    await createOwnerPairingOffer(server, {
      scope: 'mobile',
      address: '100.64.1.20',
      ttlSeconds: 7200
    })
    expect(server.createPairingOffer).toHaveBeenCalledWith(
      expect.objectContaining({ offerTtlMs: 60 * 60_000, retireUnexchangedTicket: true })
    )
    expect(server.createMobilePairingOffer).toHaveBeenCalledWith(
      expect.objectContaining({ offerTtlMs: 7_200_000, retireUnexchangedTicket: true })
    )
  })
})
