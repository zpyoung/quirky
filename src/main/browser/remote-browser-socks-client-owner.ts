import type { Socket } from 'node:net'
import {
  darwinSocketOwnerHelperAvailable,
  isOwnDarwinConnection,
  retainDarwinSocketOwnerHelper
} from './darwin-socket-owner-helper'

export type SocksClientOwnerVerdict =
  | { allowed: true }
  | { allowed: false; reason: 'lookup-failed'; detail: string }

type Endpoint = { host: string; port: number }
type AcceptedSocket = {
  localAddress?: string
  localPort?: number
  remoteAddress?: string
  remotePort?: number
}

/** Admits a loopback client once its owner checks out. Chromium can't authenticate to SOCKS, so the owner is the only credential. */
export function createSocksClientAdmission(
  /** Names the listener in logs, e.g. a port forward. */
  listener = 'browser SOCKS'
): (socket: Socket, admit: () => void) => void {
  const logged = new Set<string>()
  const logOnce = (verdict: Extract<SocksClientOwnerVerdict, { allowed: false }>): void => {
    if (logged.has(verdict.reason)) {
      return
    }
    logged.add(verdict.reason)
    console.warn(
      `[browser-tunnel] Refused a ${listener} connection: could not confirm its owner (${verdict.detail}).`
    )
  }
  return (socket, admit) => {
    if (!isLoopbackAddress(socket.remoteAddress)) {
      socket.destroy()
      return
    }
    // A connection that closes before its owner check never costs one. A half-close is not a close:
    // forwards stay half-open, and the client may still be reading.
    const closed = new AbortController()
    const abort = (): void => closed.abort()
    socket.once('close', abort)
    // A pauseOnConnect socket doesn't notice a reset until it reads; bytes stay buffered.
    socket.read(0)
    void verifySocksClientOwner(socket, closed.signal).then((verdict) => {
      socket.off('close', abort)
      if (socket.destroyed) {
        return
      }
      // Its lookup was dropped because the client left; nothing to report.
      if (!verdict.allowed && closed.signal.aborted) {
        socket.destroy()
        return
      }
      if (verdict.allowed) {
        admit()
        return
      }
      logOnce(verdict)
      socket.destroy()
    })
  }
}

/** Refuses to open a listener whose connections would all be refused for want of the macOS owner helper. */
export async function assertSocksClientOwnerLookup(listener: string): Promise<void> {
  const unavailable = await ownerLookupUnavailableReason()
  if (unavailable === null) {
    return
  }
  if (process.env.QUIRKY_E2E_BROWSER_PAGE_BOOTSTRAP === '1') {
    console.warn('[e2e-browser-page-bootstrap] socks_listener owner_helper_unavailable')
  }
  throw new Error(
    `Can't start the ${listener}: Quirky can't confirm which account on this computer opens each connection (${unavailable}).`
  )
}

/** Keeps the owner lookup ready while a listener is open (it runs a helper); call the result on close. */
export function holdSocksClientOwnerLookup(): () => void {
  return retainDarwinSocketOwnerHelper()
}

/** The client end of the connection must belong to this account: the helper looks among this account's own processes. */
export async function verifySocksClientOwner(
  socket: AcceptedSocket,
  /** Aborts when the connection closes, so a queued lookup is dropped unscanned. */
  closed?: AbortSignal
): Promise<SocksClientOwnerVerdict> {
  const unavailable = await ownerLookupUnavailableReason()
  if (unavailable !== null) {
    return { allowed: false, reason: 'lookup-failed', detail: unavailable }
  }
  const client = toEndpoint(socket.remoteAddress, socket.remotePort)
  const listener = toEndpoint(socket.localAddress, socket.localPort)
  if (!client || !listener) {
    return { allowed: false, reason: 'lookup-failed', detail: 'socket has no address' }
  }
  try {
    // Another account's sockets are unreadable without root, so they read as not ours.
    return (await isOwnDarwinConnection(client, listener, closed))
      ? { allowed: true }
      : { allowed: false, reason: 'lookup-failed', detail: 'no process of this account holds it' }
  } catch (error) {
    return {
      allowed: false,
      reason: 'lookup-failed',
      detail: error instanceof Error ? error.message : String(error)
    }
  }
}

async function ownerLookupUnavailableReason(): Promise<string | null> {
  return (await darwinSocketOwnerHelperAvailable())
    ? null
    : 'the macOS socket owner helper is missing'
}

function toEndpoint(address: string | undefined, port: number | undefined): Endpoint | null {
  if (!address || !port) {
    return null
  }
  // An IPv4 connection may be reported v4-mapped; the helper matches it as plain IPv4.
  const host = address.toLowerCase().startsWith('::ffff:') ? address.slice(7) : address
  return { host, port }
}

function isLoopbackAddress(address: string | undefined): boolean {
  return (
    address === '::1' ||
    address?.startsWith('127.') === true ||
    address?.toLowerCase().startsWith('::ffff:127.') === true
  )
}
