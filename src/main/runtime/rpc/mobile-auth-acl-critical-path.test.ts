// Why: the E2EE auth handshake used to persist `lastSeenAt` inline, stalling the main thread; these
// tests pin how many secure writes land on the auth critical path, not wall-clock, so they are
// deterministic under load.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WebSocket } from 'ws'

import { DEVICE_REGISTRY_FILENAME } from '../mobile-pairing-files'
import { DeviceRegistry, type DeviceEntry } from '../device-registry'
import { decrypt, deriveSharedKey, encrypt, generateKeyPair } from '../../../shared/e2ee-crypto'
import { MobileSocketWiring, type MobileSocketTransport } from './mobile-socket-wiring'
import type * as SecureFile from '../../../shared/secure-file'

const secureWrites = vi.hoisted(() => ({ record: (): void => {} }))
vi.mock('../../../shared/secure-file', async (importOriginal) => {
  const actual = await importOriginal<typeof SecureFile>()
  return {
    ...actual,
    writeSecureJsonFile: (...args: Parameters<typeof actual.writeSecureJsonFile>) => {
      secureWrites.record()
      return actual.writeSecureJsonFile(...args)
    },
    writeDurableSecureJsonFile: (...args: Parameters<typeof actual.writeDurableSecureJsonFile>) => {
      secureWrites.record()
      return actual.writeDurableSecureJsonFile(...args)
    }
  }
})

/** One registry save is one secure write: no verify-then-rewrite passes around it. */
const WRITES_PER_SAVE = 1

type TimelineEntry = 'secure-write' | 'e2ee_ready' | 'e2ee_authenticated' | 'other-frame'

class FakeSocket {
  readonly OPEN = 1
  readyState = this.OPEN
  bufferedAmount = 0
  readonly sent: (string | Buffer)[] = []
  readonly close = vi.fn()
  send: (data: string | Buffer) => void = (data) => {
    this.sent.push(data)
  }
}

class FakeTransport implements MobileSocketTransport {
  private messageHandler: Parameters<MobileSocketTransport['onMessage']>[0] | null = null
  readonly setClientId = vi.fn()
  readonly terminateClientConnections = vi.fn(() => 0)

  onMessage(handler: Parameters<MobileSocketTransport['onMessage']>[0]): void {
    this.messageHandler = handler
  }

  onConnectionClose(): void {}

  receive(ws: FakeSocket, message: string): void {
    this.messageHandler?.(message, vi.fn(), ws as unknown as WebSocket)
  }
}

describe('mobile auth critical path', () => {
  const timeline: TimelineEntry[] = []
  let userDataPath = ''

  beforeEach(() => {
    timeline.length = 0
    userDataPath = mkdtempSync(join(tmpdir(), 'quirky-auth-writes-'))
    secureWrites.record = () => timeline.push('secure-write')
  })

  afterEach(() => {
    vi.useRealTimers()
    rmSync(userDataPath, { recursive: true, force: true })
  })

  function authenticate(
    registry: DeviceRegistry,
    device: DeviceEntry
  ): { ws: FakeSocket; sharedKey: Uint8Array } {
    const desktop = generateKeyPair()
    const phone = generateKeyPair()
    const ws = new FakeSocket()
    const sharedKey = deriveSharedKey(phone.secretKey, desktop.publicKey)
    ws.send = vi.fn((data: string | Buffer) => {
      ws.sent.push(data)
      const text = data.toString()
      const plaintext = text.startsWith('{') ? text : (decrypt(text, sharedKey) ?? '')
      const type = (JSON.parse(plaintext || '{}') as { type?: string }).type
      timeline.push(type === 'e2ee_ready' || type === 'e2ee_authenticated' ? type : 'other-frame')
    })
    const transport = new FakeTransport()
    const wiring = new MobileSocketWiring({
      deviceRegistry: registry,
      e2eeKeypair: {
        publicKey: desktop.publicKey,
        secretKey: desktop.secretKey,
        publicKeyB64: Buffer.from(desktop.publicKey).toString('base64')
      },
      onText: vi.fn(),
      onBinary: vi.fn(),
      onClose: vi.fn()
    })
    wiring.attachTransport(transport)
    transport.receive(
      ws,
      JSON.stringify({
        type: 'e2ee_hello',
        publicKeyB64: Buffer.from(phone.publicKey).toString('base64')
      })
    )
    transport.receive(
      ws,
      encrypt(JSON.stringify({ type: 'e2ee_auth', deviceToken: device.token }), sharedKey)
    )
    return { ws, sharedKey }
  }

  function readPersistedDevices(): DeviceEntry[] {
    return JSON.parse(
      readFileSync(join(userDataPath, DEVICE_REGISTRY_FILENAME), 'utf-8')
    ) as DeviceEntry[]
  }

  it('emits e2ee_authenticated without a single secure write on the critical path', () => {
    const registry = new DeviceRegistry(userDataPath)
    const device = registry.addDevice('Phone', 'runtime')
    // Why: a re-connecting device is the measured case; the first sighting is covered below.
    registry.updateLastSeen(device.deviceId)
    timeline.length = 0

    authenticate(registry, device)

    expect(timeline).toEqual(['e2ee_ready', 'e2ee_authenticated'])

    registry.flushPendingLastSeen()
    // The write is deferred, never dropped.
    expect(timeline.filter((entry) => entry === 'secure-write')).toHaveLength(WRITES_PER_SAVE)
    expect(readPersistedDevices()[0]?.lastSeenAt).toBe(
      registry.getDevice(device.deviceId)?.lastSeenAt
    )
  })

  it('still persists the first sighting before authenticating', () => {
    const registry = new DeviceRegistry(userDataPath)
    const device = registry.addDevice('Phone', 'runtime')
    timeline.length = 0

    authenticate(registry, device)

    // Why: rotatePendingDevice drops entries disk says were never scanned, so this write stays inline.
    expect(timeline).toEqual([
      'e2ee_ready',
      ...Array<TimelineEntry>(WRITES_PER_SAVE).fill('secure-write'),
      'e2ee_authenticated'
    ])
    expect(readPersistedDevices()[0]?.lastSeenAt).toBeGreaterThan(0)
  })

  it('coalesces a reconnect burst into one deferred write', () => {
    vi.useFakeTimers()
    const registry = new DeviceRegistry(userDataPath)
    const device = registry.addDevice('Phone', 'runtime')
    registry.updateLastSeen(device.deviceId)
    timeline.length = 0

    for (let attempt = 0; attempt < 5; attempt += 1) {
      authenticate(registry, device)
    }

    expect(timeline.filter((entry) => entry === 'secure-write')).toHaveLength(0)
    vi.advanceTimersByTime(250)
    expect(timeline.filter((entry) => entry === 'secure-write')).toHaveLength(WRITES_PER_SAVE)
  })

  it('cancels the deferred rewrite when another registry save persists the timestamp', () => {
    vi.useFakeTimers()
    const registry = new DeviceRegistry(userDataPath)
    const device = registry.addDevice('Phone', 'runtime')
    registry.updateLastSeen(device.deviceId)
    timeline.length = 0

    registry.updateLastSeenDeferred(device.deviceId)
    registry.addDevice('Other client', 'runtime')
    expect(timeline.filter((entry) => entry === 'secure-write')).toHaveLength(WRITES_PER_SAVE)

    vi.advanceTimersByTime(250)
    expect(timeline.filter((entry) => entry === 'secure-write')).toHaveLength(WRITES_PER_SAVE)
  })
})
