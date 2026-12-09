import type { Socket } from 'node:net'

/** Admits a loopback client; Chromium can't authenticate to SOCKS, so the listener's address is the only gate. */
export function createSocksClientAdmission(): (socket: Socket, admit: () => void) => void {
  return (socket, admit) => {
    if (!isLoopbackAddress(socket.remoteAddress)) {
      socket.destroy()
      return
    }
    admit()
  }
}

function isLoopbackAddress(address: string | undefined): boolean {
  return (
    address === '::1' ||
    address === '127.0.0.1' ||
    (address?.startsWith('::ffff:127.') ?? false) ||
    (address?.startsWith('127.') ?? false)
  )
}
