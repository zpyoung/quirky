import { connect } from 'node:net'
import { networkInterfaces } from 'node:os'
import { Duplex, PassThrough } from 'node:stream'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { useVouchingSocketOwnerHelper } from '../browser/darwin-socket-owner-helper.test-fixture'
import { PairedPortForwardProvider } from './paired-port-forward-provider'
import type { PairedPortForwardTunnel } from './paired-port-forward-tunnel'

function echoTunnel(opened: { host: string; port: number }[]): PairedPortForwardTunnel {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the provider calls only open and isDisposed.
  return {
    isDisposed: () => false,
    open: async (target: { host: string; port: number }) => {
      opened.push(target)
      return new PassThrough()
    }
  } as unknown as PairedPortForwardTunnel
}

/** Answers only once the client has finished its request, as an HTTP/1.0 server does. */
function replyAfterRequestTunnel(): PairedPortForwardTunnel {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the provider calls only open and isDisposed.
  return {
    isDisposed: () => false,
    open: async () => {
      const received: Buffer[] = []
      return new Duplex({
        read() {},
        write(chunk: Buffer, _encoding, callback) {
          received.push(chunk)
          callback()
        },
        final(callback) {
          setTimeout(() => {
            this.push(Buffer.concat(received))
            this.push(null)
          }, 20)
          callback()
        }
      })
    }
  } as unknown as PairedPortForwardTunnel
}

function hasIpv6Loopback(): boolean {
  return Object.values(networkInterfaces()).some((addresses) =>
    addresses?.some((address) => address.address === '::1')
  )
}

function roundTrip(port: number, payload: string, host = '127.0.0.1'): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port }, () => socket.write(payload))
    socket.once('data', (data) => {
      resolve(data.toString())
      socket.destroy()
    })
    socket.once('error', reject)
  })
}

describe('PairedPortForwardProvider', () => {
  // Every forward checks its connections' owner through the bundled helper.
  let restoreOwnerHelper = async (): Promise<void> => {}
  beforeAll(async () => {
    restoreOwnerHelper = (await useVouchingSocketOwnerHelper()).restore
  })
  afterAll(() => restoreOwnerHelper())

  it('listens on both loopbacks only and frees the port on close', async () => {
    const opened: { host: string; port: number }[] = []
    const forward = await new PairedPortForwardProvider().start(echoTunnel(opened), {
      id: 'pf-1',
      connectionId: 'environment-a',
      localHost: '127.0.0.1',
      localPort: 0,
      remoteHost: 'localhost',
      remotePort: 5173
    })
    const port = forward.entry.localPort
    try {
      expect(await roundTrip(port, 'GET / HTTP/1.1\r\n\r\n')).toBe('GET / HTTP/1.1\r\n\r\n')
      // A browser tries [::1] first for localhost; that must reach the server too, not a local service.
      if (hasIpv6Loopback()) {
        expect(await roundTrip(port, 'ipv6', '::1')).toBe('ipv6')
      }
      expect(opened.every((target) => target.host === 'localhost' && target.port === 5173)).toBe(
        true
      )
    } finally {
      await forward.close()
    }
    await expect(roundTrip(port, 'x')).rejects.toMatchObject({ code: 'ECONNREFUSED' })
  })

  it('still delivers the response after the client shuts down its request side', async () => {
    const forward = await new PairedPortForwardProvider().start(replyAfterRequestTunnel(), {
      id: 'pf-3',
      connectionId: 'environment-a',
      localHost: '127.0.0.1',
      localPort: 0,
      remoteHost: 'localhost',
      remotePort: 5173
    })
    try {
      const reply = await new Promise<string>((resolve, reject) => {
        const chunks: Buffer[] = []
        const socket = connect({ host: '127.0.0.1', port: forward.entry.localPort }, () =>
          socket.end('request')
        )
        socket.on('data', (chunk: Buffer) => chunks.push(chunk))
        socket.once('end', () => resolve(Buffer.concat(chunks).toString()))
        socket.once('error', reject)
      })
      expect(reply).toBe('request')
    } finally {
      await forward.close()
    }
  })
})
