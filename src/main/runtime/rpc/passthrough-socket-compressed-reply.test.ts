import { afterEach, expect, it, vi } from 'vitest'
import { WebSocketServer } from 'ws'
import { generateKeyPair, publicKeyToBase64 } from '../../../shared/e2ee-crypto'
import { COMPRESSED_FRAMES_CLIENT_CAPABILITY } from '../../../shared/paired-e2ee-compressed-frame'
import { remoteRuntimeE2EEV2HostLatchStore } from '../../../shared/remote-runtime-e2ee-v2-host-latch'
import { openRemoteRuntimePassthroughSocket } from '../../../shared/remote-runtime-passthrough-socket'
import { E2EEChannel } from './e2ee-channel'

afterEach(() => void vi.unstubAllEnvs())

it('hands a passthrough client the text of a reply the host gzipped', async () => {
  vi.stubEnv('QUIRKY_DISABLE_MOBILE_COMPRESSED_FRAMES', '0')
  const keys = generateKeyPair()
  const hostPublicKeyB64 = publicKeyToBase64(keys.publicKey)
  // Only v2 frames are compressed, and a long-lived socket speaks v2 only to a host known to.
  remoteRuntimeE2EEV2HostLatchStore().latch(hostPublicKeyB64)
  const reply = JSON.stringify({ id: 'large', ok: true, result: 'x'.repeat(4096) })
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  server.on('connection', (ws) => {
    const channel = new E2EEChannel(ws, {
      serverSecretKey: keys.secretKey,
      resolveAuthenticatedDevice: (deviceToken) => ({
        deviceId: 'device-1',
        deviceToken,
        scope: 'mobile',
        clientId: deviceToken,
        callerFingerprint: 'test-fingerprint',
        credentialRevision: 0
      }),
      onReady: (ready) => ready.onMessage((_request, respond) => respond(reply)),
      onError: () => ws.close()
    })
    ws.on('message', (data) => channel.handleRawMessage(data.toString()))
  })
  await new Promise((resolve) => server.once('listening', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  const onText = vi.fn()
  const onBinary = vi.fn()
  const socket = await openRemoteRuntimePassthroughSocket(
    {
      endpoint: `ws://127.0.0.1:${port}`,
      hostPublicKeyB64,
      credential: { kind: 'token', deviceToken: 'device-token' }
    },
    [COMPRESSED_FRAMES_CLIENT_CAPABILITY],
    { onText, onBinary, onClose: vi.fn() },
    { timeoutMs: 5_000 }
  )
  try {
    socket.send('{}')
    await vi.waitFor(() => expect(onText).toHaveBeenCalledWith(reply))
    expect(onBinary).not.toHaveBeenCalled()
  } finally {
    socket.close()
    await new Promise((resolve) => server.close(resolve))
  }
})
