import { connect, createServer } from 'node:net'
import { Duplex } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import type { SshConnection } from '../connection/ssh-connection'
import { listenForPortForward, Ssh2PortForwardProvider } from './ssh2-port-forward-provider'

function startForward(channel: Duplex) {
  const client = {
    forwardOut: (
      _srcHost: string,
      _srcPort: number,
      _host: string,
      _port: number,
      callback: (error: Error | undefined, channel: Duplex) => void
    ) => callback(undefined, channel)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the provider calls only getClient, and only forwardOut on the client.
  const connection = { getClient: () => client } as unknown as SshConnection
  return new Ssh2PortForwardProvider().start(connection, {
    id: 'pf-1',
    connectionId: 'conn-1',
    localHost: '127.0.0.1',
    localPort: 0,
    remoteHost: 'localhost',
    remotePort: 11211
  })
}

/** ssh2 channels have close() on top of Duplex, and report 'close' only by hand. */
function fakeChannel(options: ConstructorParameters<typeof Duplex>[0]): Duplex {
  return Object.assign(new Duplex({ read() {}, emitClose: false, ...options }), {
    close: () => undefined
  })
}

/** ssh2 emits 'close' right after 'end', once the buffered reply was read. */
function closeFromRemote(channel: Duplex): void {
  channel.once('end', () => channel.emit('close'))
  channel.push(null)
}

describe('listenForPortForward', () => {
  it('keeps an error handler once listening, so an accept failure cannot crash main', async () => {
    const server = createServer()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      await listenForPortForward(server, '127.0.0.1', 0)
      expect(() => server.emit('error', new Error('accept EMFILE'))).not.toThrow()
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('accept EMFILE'))
    } finally {
      warn.mockRestore()
      await new Promise((resolve) => server.close(resolve))
    }
  })
})

describe('Ssh2PortForwardProvider', () => {
  it('still delivers the reply after the client shuts down its request side', async () => {
    const received: Buffer[] = []
    const channel = fakeChannel({
      write(chunk: Buffer, _encoding, callback) {
        received.push(chunk)
        callback()
      },
      final(callback) {
        callback()
        setImmediate(() => {
          channel.push(Buffer.concat(received))
          closeFromRemote(channel)
        })
      }
    })
    const forward = await startForward(channel)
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

  it('closes a client that holds its side open after the channel closed', async () => {
    const channel = fakeChannel({
      write(_chunk, _encoding, callback) {
        callback()
        closeFromRemote(channel)
      }
    })
    const forward = await startForward(channel)
    const socket = connect({
      host: '127.0.0.1',
      port: forward.entry.localPort,
      allowHalfOpen: true
    })
    try {
      const failure = await new Promise<NodeJS.ErrnoException>((resolve) => {
        socket.once('error', resolve)
        socket.once('end', () => {
          const writeUntilRefused = (): void => {
            socket.write('late', (error) => {
              if (!error) {
                setImmediate(writeUntilRefused)
              }
            })
          }
          writeUntilRefused()
        })
        socket.resume()
        socket.write('request')
      })
      expect(['ECONNRESET', 'EPIPE']).toContain(failure.code)
    } finally {
      socket.destroy()
      await forward.close()
    }
  })
})
