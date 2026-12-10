import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { DesktopPairingNotification } from '../../shared/desktop-pairing-notification'
import { pairedRuntimeConnectionFromOffer } from '../../shared/paired-runtime-connection'
import { parsePairingCode } from '../../shared/pairing'
import { RemoteRuntimeSharedControlConnection } from '../../shared/remote-runtime-shared-control-connection'
import { QuirkyRuntimeService } from './quirky-runtime'
import { QuirkyRuntimeRpcServer } from './runtime-rpc'
import { waitFor } from './runtime-rpc-test-harness'

const TEST_TIMEOUT_MS = 15_000

function availableRuntimeOffer(reply: unknown): { deviceId: string; pairingUrl: string } {
  if (
    typeof reply !== 'object' ||
    reply === null ||
    !('result' in reply) ||
    typeof reply.result !== 'object' ||
    reply.result === null ||
    !('available' in reply.result) ||
    reply.result.available !== true ||
    !('deviceId' in reply.result) ||
    typeof reply.result.deviceId !== 'string' ||
    !('pairingUrl' in reply.result) ||
    typeof reply.result.pairingUrl !== 'string'
  ) {
    throw new Error('Expected an available runtime pairing offer')
  }
  return { deviceId: reply.result.deviceId, pairingUrl: reply.result.pairingUrl }
}

describe('desktop pairing notifications', () => {
  it(
    'announces CLI-minted offers and each primary device once, on its first connection',
    { timeout: TEST_TIMEOUT_MS },
    async () => {
      const userDataPath = mkdtempSync(join(tmpdir(), 'quirky-desktop-pairing-notice-'))
      const server = new QuirkyRuntimeRpcServer({
        runtime: new QuirkyRuntimeService(),
        userDataPath,
        enableWebSocket: true,
        wsPort: 0
      })
      const notifications: DesktopPairingNotification[] = []
      server.setOnDesktopPairingNotification((notification) => notifications.push(notification))
      await server.start()
      const connections: RemoteRuntimeSharedControlConnection[] = []
      try {
        // The desktop's own Settings offers are not announced back to it.
        expect(server.createPairingOffer({ scope: 'runtime', name: 'Desktop' }).available).toBe(
          true
        )
        expect(notifications).toEqual([])

        const offer = availableRuntimeOffer(
          await server['handleMessage'](
            JSON.stringify({
              id: 'cli-offer',
              method: 'pairing.createOffer',
              authToken: server['authToken'],
              params: { scope: 'runtime', address: '127.0.0.1', rotate: true }
            })
          )
        )
        expect(notifications).toEqual([
          expect.objectContaining({
            kind: 'cli-offer-created',
            deviceId: offer.deviceId,
            scope: 'runtime'
          })
        ])

        const pairing = parsePairingCode(offer.pairingUrl)!
        for (let attempt = 0; attempt < 2; attempt += 1) {
          const connection = new RemoteRuntimeSharedControlConnection(
            pairedRuntimeConnectionFromOffer(pairing)
          )
          connections.push(connection)
          await connection.request('status.get', null, 5_000).catch(() => {})
          connection.close()
        }
        await waitFor(() => notifications.length >= 2)
        expect(notifications.slice(1)).toEqual([
          expect.objectContaining({
            kind: 'device-paired',
            deviceId: offer.deviceId,
            scope: 'runtime',
            source: 'loopback'
          })
        ])

        const registry = server.getDeviceRegistry()!
        const parent = registry.addDevice('Parent Desktop', 'runtime')
        registry.updateLastSeen(parent.deviceId)
        const [delegated] = registry.upsertDelegatedMobileDevices(parent, [
          { phoneKey: 'phone-1', name: 'Relayed Phone' }
        ])
        expect(registry.updateLastSeenDeferred(delegated!.deviceId)).toBeNull()

        // A first sighting whose persist failed still announces on the next sighting.
        const flaky = registry.addDevice('Flaky Disk Phone', 'mobile')
        const originalSave = registry['save'].bind(registry)
        registry['save'] = () => {
          throw new Error('disk full')
        }
        expect(() => registry.updateLastSeenDeferred(flaky.deviceId)).toThrow('disk full')
        registry['save'] = originalSave
        expect(registry.updateLastSeenDeferred(flaky.deviceId)?.deviceId).toBe(flaky.deviceId)
        expect(registry.updateLastSeenDeferred(flaky.deviceId)).toBeNull()
      } finally {
        for (const connection of connections) {
          connection.close()
        }
        await server.stop()
        rmSync(userDataPath, { recursive: true, force: true })
      }
    }
  )
})
