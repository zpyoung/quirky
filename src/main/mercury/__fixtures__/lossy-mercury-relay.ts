// A loopback relay between the session client and a real Mercury owner's native socket. It passes
// every frame through unchanged, the ticket subprotocol included, until it is told to lose what the
// owner says after the next submit: then the owner's reply and events on that connection never
// arrive, as on a connection that dropped just after the owner admitted the send.

import { createServer, type IncomingMessage, type Server } from 'node:http'
import { WebSocket, WebSocketServer, type RawData } from 'ws'
import type { MercuryOwnerLease } from '../mercury-owner-lease'

const WIRE_PROTOCOL = 'hermes-gateway-v1'

export class LossyMercuryRelay {
  /** Set to lose everything the owner sends on a connection once its next submit passes. */
  loseAfterNextSubmit = false
  /** Every method the client sent, by relayed connection. */
  readonly sent: { connection: number; method: string }[] = []
  /** What the owner said that the client never received: event types, or `reply`. */
  readonly lost: string[] = []
  /** The owner instances dialled through this relay, in order. */
  readonly instances: string[] = []
  private target = ''
  private port = 0
  private connections = 0
  private http: Server | null = null
  private wss: WebSocketServer | null = null
  private readonly sockets = new Set<WebSocket>()

  async listen(): Promise<this> {
    const http = createServer()
    const wss = new WebSocketServer({
      server: http,
      path: '/api/ws',
      handleProtocols: (protocols) => (protocols.has(WIRE_PROTOCOL) ? WIRE_PROTOCOL : false)
    })
    wss.on('connection', (client, request) => this.relay(client, request))
    await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
    const address = http.address()
    if (!address || typeof address === 'string') {
      throw new Error('the relay has no port')
    }
    this.port = address.port
    this.http = http
    this.wss = wss
    return this
  }

  async close(): Promise<void> {
    for (const socket of Array.from(this.sockets)) {
      socket.terminate()
    }
    this.wss?.close()
    await new Promise<void>((resolve) => (this.http ? this.http.close(() => resolve()) : resolve()))
  }

  /** Drops every relayed connection, as a network change would; new connections still relay. */
  dropConnections(): void {
    for (const socket of Array.from(this.sockets)) {
      socket.terminate()
    }
  }

  methods(name: string): { connection: number; method: string }[] {
    return this.sent.filter((entry) => entry.method === name)
  }

  /** The lease as callers get it: the owner's own, dialled through this relay. */
  lease(lease: MercuryOwnerLease): MercuryOwnerLease {
    this.instances.push(lease.instanceId)
    const dial = (): string => {
      this.target = lease.websocketUrl
      return `ws://127.0.0.1:${this.port}/api/ws`
    }
    return {
      get profileId() {
        return lease.profileId
      },
      get instanceId() {
        return lease.instanceId
      },
      get authorityEpoch() {
        return lease.authorityEpoch
      },
      get runtimeVersion() {
        return lease.runtimeVersion
      },
      get runtime() {
        return lease.runtime
      },
      get websocketUrl() {
        return dial()
      },
      get retired() {
        return lease.retired
      },
      mintPrivateTicket: () => lease.mintPrivateTicket(),
      hold: (reason) => lease.hold(reason),
      onRetired: (listener) => lease.onRetired(listener),
      release: () => lease.release()
    }
  }

  private relay(client: WebSocket, request: IncomingMessage): void {
    const connection = (this.connections += 1)
    const protocols = String(request.headers['sec-websocket-protocol'] ?? '')
      .split(',')
      .map((protocol) => protocol.trim())
      .filter((protocol) => protocol.length > 0)
    const target = new URL(this.target)
    target.search = new URL(request.url ?? '/', 'ws://127.0.0.1').search
    const upstream = new WebSocket(target, protocols, { followRedirects: false })
    this.sockets.add(client)
    this.sockets.add(upstream)
    const early: string[] = []
    let losing = false
    upstream.on('open', () => {
      for (const frame of early.splice(0)) {
        upstream.send(frame)
      }
    })
    client.on('message', (data) => {
      const text = rawText(data)
      const method = frameField(text, 'method')
      if (method) {
        this.sent.push({ connection, method })
      }
      if (method === 'prompt.submit' && this.loseAfterNextSubmit) {
        this.loseAfterNextSubmit = false
        losing = true
      }
      if (upstream.readyState === WebSocket.OPEN) {
        upstream.send(text)
      } else {
        early.push(text)
      }
    })
    upstream.on('message', (data) => {
      const text = rawText(data)
      if (losing) {
        this.lost.push(frameField(text, 'method') === 'event' ? eventType(text) : 'reply')
        return
      }
      client.send(text)
    })
    const end = (): void => {
      client.terminate()
      upstream.terminate()
      this.sockets.delete(client)
      this.sockets.delete(upstream)
    }
    for (const socket of [client, upstream]) {
      socket.on('close', end)
      socket.on('error', end)
    }
  }
}

function rawText(data: RawData): string {
  if (Buffer.isBuffer(data)) {
    return data.toString('utf8')
  }
  if (Array.isArray(data)) {
    return Buffer.concat(data).toString('utf8')
  }
  return Buffer.from(data).toString('utf8')
}

function parsed(text: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text)
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value))
      : {}
  } catch {
    return {}
  }
}

function frameField(text: string, field: string): string | null {
  const value = parsed(text)[field]
  return typeof value === 'string' ? value : null
}

function eventType(text: string): string {
  const params = parsed(text).params
  const type =
    typeof params === 'object' && params !== null && 'type' in params ? params.type : null
  return typeof type === 'string' ? type : 'event'
}
