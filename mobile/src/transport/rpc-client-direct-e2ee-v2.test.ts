import nacl from 'tweetnacl'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DesktopMobileE2EEV2Session } from '../../../src/main/runtime/rpc/mobile-e2ee-v2-desktop-session'
import {
  installMockWebSocket,
  mockSockets,
  type MockWebSocket
} from '../test-support/mock-web-socket'

vi.mock(
  './mobile-runtime-capability-negotiation',
  () => import('./immediate-capability-negotiation.test-fixture')
)

import AsyncStorage from '@react-native-async-storage/async-storage'
import {
  hydrateE2EEV2HostLatch,
  isHostLatchedToE2EEV2,
  latchHostToE2EEV2,
  resetE2EEV2HostLatchForTests
} from './e2ee-v2-host-latch'
import { connect } from './rpc-client'
import { deferredPromise } from '../test-support/deferred-promise'

const storage = new Map<string, string>()
const desktopKeys = nacl.box.keyPair()
const desktopPublicKeyB64 = Buffer.from(desktopKeys.publicKey).toString('base64')
const LEGACY_HELLO = { type: 'e2ee_hello', publicKeyB64: expect.any(String) }
const flush = () => vi.advanceTimersByTimeAsync(0)

async function nextSocket(): Promise<MockWebSocket> {
  const count = mockSockets.length
  for (let elapsed = 0; mockSockets.length === count && elapsed < 60_000; elapsed += 100) {
    await vi.advanceTimersByTimeAsync(100)
  }
  return mockSockets.at(-1)!
}

function firstFrame(socket: MockWebSocket): unknown {
  return JSON.parse(String(socket.sent[0]))
}

function requestIdOf(plaintext: string | null): string {
  const value: unknown = JSON.parse(plaintext ?? 'null')
  return value && typeof value === 'object' && 'id' in value ? String(value.id) : ''
}

function createHost(socket: MockWebSocket, serverSecretKey = desktopKeys.secretKey) {
  return DesktopMobileE2EEV2Session.create({
    hello: firstFrame(socket),
    serverSecretKey,
    expectedContext: { transport: 'direct' }
  })
}

function connectToDesktop() {
  const client = connect('ws://desktop.invalid', 'device-token', desktopPublicKeyB64)
  return { client, socket: mockSockets[0]! }
}

/** A never-latched host refuses the first v2 hello, so the redial is free to choose legacy. */
async function connectPastRefusedHello() {
  await hydrateE2EEV2HostLatch()
  const { client, socket } = connectToDesktop()
  socket.open()
  socket.serverClose(4001)
  await vi.advanceTimersByTimeAsync(2_000)
  return { client, retry: mockSockets[1]! }
}

// Plays the current host's direct v2 handshake with real crypto.
async function completeHostV2Handshake(socket: MockWebSocket): Promise<DesktopMobileE2EEV2Session> {
  const host = createHost(socket)
  expect(host).not.toBeNull()
  socket.receive(JSON.stringify(host!.ready))
  await flush()
  expect(JSON.parse(host!.openText(String(socket.sent[1]))!)).toEqual({
    type: 'e2ee_auth',
    v: 2,
    transcriptHashB64: host!.transcriptHashB64,
    deviceToken: 'device-token'
  })
  socket.receive(
    host!.sealText(
      JSON.stringify({
        type: 'e2ee_authenticated',
        v: 2,
        transcriptHashB64: host!.transcriptHashB64
      })
    )
  )
  await flush()
  return host!
}

describe('direct connections use E2EE v2 framing', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    installMockWebSocket()
    storage.clear()
    resetE2EEV2HostLatchForTests()
    vi.mocked(AsyncStorage.getItem).mockImplementation(async (key) => storage.get(key) ?? null)
    vi.mocked(AsyncStorage.setItem).mockImplementation(async (key, value) => {
      storage.set(key, value)
    })
  })

  afterEach(() => vi.useRealTimers())

  it('sends a direct v2 hello, authenticates, and exchanges sealed RPC frames', async () => {
    const { client, socket } = connectToDesktop()
    socket.open()
    expect(firstFrame(socket)).toMatchObject({
      type: 'e2ee_hello',
      v: 2,
      context: { transport: 'direct' }
    })
    expect(firstFrame(socket)).not.toHaveProperty('publicKeyB64')

    const host = await completeHostV2Handshake(socket)
    expect(client.getState()).toBe('connected')

    const pending = client.sendRequest('status.get', {})
    await flush()
    const id = requestIdOf(host.openText(String(socket.sent.at(-1))))
    socket.receive(host.sealText(JSON.stringify({ id, ok: true, result: { up: 1 } })))
    await expect(pending).resolves.toMatchObject({ ok: true, result: { up: 1 } })
    expect(isHostLatchedToE2EEV2(desktopPublicKeyB64)).toBe(true)
    client.close()
  })

  it('falls back to legacy framing only for a never-latched host that refuses the v2 hello', async () => {
    const { client, retry } = await connectPastRefusedHello()
    retry.open()
    expect(firstFrame(retry)).toEqual(LEGACY_HELLO)
    client.close()
  })

  it('never falls back to legacy for a host already seen speaking v2 (relay then LAN)', async () => {
    await hydrateE2EEV2HostLatch()
    latchHostToE2EEV2(desktopPublicKeyB64)
    const { client, socket } = connectToDesktop()
    socket.open()
    socket.serverClose(4001)
    await vi.advanceTimersByTimeAsync(2_000)

    mockSockets[1]!.open()
    expect(firstFrame(mockSockets[1]!)).toMatchObject({ type: 'e2ee_hello', v: 2 })
    client.close()
  })

  it('refuses a legacy e2ee_ready answering its v2 hello and sends no credential', async () => {
    const { client, socket } = connectToDesktop()
    socket.open()
    socket.receive(JSON.stringify({ type: 'e2ee_ready' }))
    await flush()

    expect(socket.close).toHaveBeenCalled()
    expect(socket.sent).toHaveLength(1)
    expect(client.getState()).not.toBe('connected')
    client.close()
  })

  it('does not exhaust the auth budget on an old host while the latch store is still loading', async () => {
    const storageRead = deferredPromise<null>()
    vi.mocked(AsyncStorage.getItem).mockImplementationOnce(() => storageRead.promise)
    let { client, socket } = connectToDesktop()
    for (let attempt = 0; attempt < 4; attempt++) {
      socket.open()
      expect(firstFrame(socket)).toMatchObject({ v: 2 })
      socket.serverClose(4001)
      socket = await nextSocket()
    }
    expect(client.getState()).not.toBe('auth-failed')

    storageRead.resolve(null)
    await flush()
    socket.serverClose(1006)
    socket = await nextSocket()
    socket.open()
    expect(firstFrame(socket)).toEqual(LEGACY_HELLO)
    client.close()
  })

  it('applies a latch recorded while a legacy dial was pending', async () => {
    const { client, retry } = await connectPastRefusedHello()

    // The retry chose legacy, but another connection proves v2 before this one opens.
    latchHostToE2EEV2(desktopPublicKeyB64)
    retry.open()
    expect(firstFrame(retry)).toMatchObject({ type: 'e2ee_hello', v: 2 })
    client.close()
  })

  it('sends no legacy credential when the host latches between hello and ready', async () => {
    const { client, retry: legacy } = await connectPastRefusedHello()
    legacy.open()
    expect(firstFrame(legacy)).toEqual(LEGACY_HELLO)

    latchHostToE2EEV2(desktopPublicKeyB64)
    legacy.receive(JSON.stringify({ type: 'e2ee_ready' }))
    await flush()
    expect(legacy.sent).toHaveLength(1)
    expect(legacy.close).toHaveBeenCalled()
    client.close()
  })

  it('latches auth-failed when a re-keyed host answers, as a legacy 4001 did', async () => {
    const { client } = connectToDesktop()
    const rekeyed = nacl.box.keyPair()
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt > 0) {
        await vi.advanceTimersByTimeAsync(2_000)
      }
      const socket = mockSockets.at(-1)!
      socket.open()
      socket.receive(JSON.stringify(createHost(socket, rekeyed.secretKey)!.ready))
      await flush()
      expect(socket.sent).toHaveLength(1)
    }
    expect(client.getState()).toBe('auth-failed')
    expect(isHostLatchedToE2EEV2(desktopPublicKeyB64)).toBe(false)
    client.close()
  })

  it('persists the latch so a later app session refuses to fall back', async () => {
    await hydrateE2EEV2HostLatch()
    latchHostToE2EEV2(desktopPublicKeyB64)
    await flush()
    resetE2EEV2HostLatchForTests()
    await hydrateE2EEV2HostLatch()
    expect(isHostLatchedToE2EEV2(desktopPublicKeyB64)).toBe(true)
  })
})
