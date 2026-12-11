import { isTailscaleEndpoint } from '../../../src/shared/remote-runtime-tailscale-hint'
import { compatibleMobileDirectEndpoint } from '../../../src/shared/mobile-direct-address'
import type { ConnectOptions, RpcClient, SendRequestOptions } from './rpc-client'
import { DirectConnectionLog } from './direct-connection-log'
import { AUTH_REJECTED, RpcClientAuthenticationRetry } from './rpc-client-authentication-retry'
import { RpcClientConnectionState } from './rpc-client-connection-state'
import {
  RpcClientReconnectSchedule,
  RPC_RECONNECT_ATTEMPT_LIMIT
} from './rpc-client-reconnect-schedule'
import { buildDirectRpcWireRequest, type RpcRequestFrame } from './rpc-envelope-fields'
import { RpcClientRequestTracker } from './rpc-client-request-tracker'
import { RpcClientSocketCloseController } from './rpc-client-socket-close-controller'
import { RpcClientSocketFactory } from './rpc-client-socket-factory'
import type { RpcClientSocketSession } from './rpc-client-socket-session'
import {
  RpcClientStreamRegistry,
  type RpcStreamingListener,
  type RpcStreamSubscribeOptions
} from './rpc-client-stream-registry'
import {
  LIVENESS_IDLE_MS,
  LIVENESS_PROBE_TIMEOUT_MS,
  RpcSessionLivenessWatchdog
} from './rpc-session-liveness-watchdog'
import { isStaleForegroundDial } from './rpc-stale-dial'
import type { ConnectionState, ForegroundNudgeReason, RpcResponse } from './types'
import {
  negotiateMobileRuntimeCapabilities,
  settleMobileRuntimeCapabilities
} from './mobile-runtime-capability-negotiation'

const LIVENESS_REQUEST_ID_PREFIX = 'mobile-liveness-'
const NETWORK_CHANGE_PROBE_MS = 4_000
const NETWORK_CHANGE_REDIAL_INTERVAL_MS = 12_000
const DIRECT_ADDRESS_MAX_AGE_MS = LIVENESS_IDLE_MS + LIVENESS_PROBE_TIMEOUT_MS

export class DirectRpcClient implements RpcClient {
  private socketSession: RpcClientSocketSession | null = null
  private readonly connectionState: RpcClientConnectionState
  private readonly reconnect: RpcClientReconnectSchedule
  private readonly requests: RpcClientRequestTracker
  private readonly streams: RpcClientStreamRegistry
  private readonly liveness: RpcSessionLivenessWatchdog
  private readonly socketFactory: RpcClientSocketFactory
  private readonly authenticationRetry: RpcClientAuthenticationRetry
  private readonly socketClose: RpcClientSocketCloseController
  private requestCounter = 0
  private readonly connectionLog: DirectConnectionLog
  private intentionallyClosed = false
  private authenticationGeneration = 0
  private livenessSession: RpcClientSocketSession | null = null
  private clientHostedBrowserRows = false
  private lastNetworkChangeRedialAt: number | null = null
  private nextDirectDial: { endpoint: string; expiresAt: number } | undefined
  private addressProbe: { id: string; expiresAt: number } | undefined

  constructor(
    private readonly endpoint: string,
    private readonly deviceToken: string,
    serverPublicKeyB64: string,
    private readonly options: ConnectOptions
  ) {
    this.connectionLog = new DirectConnectionLog(endpoint, options.onLog)
    this.reconnect = new RpcClientReconnectSchedule({
      openConnection: () => this.openConnection(),
      rejectConnectWaiters: (reason) => this.connectionState.rejectWaiters(reason),
      emitLog: (message, detail) =>
        this.connectionLog.emit('info', message, detail, { code: 'retry-scheduled' })
    })
    this.connectionState = new RpcClientConnectionState({
      endpoint,
      initialListener: options.onStateChange,
      getReconnectAttempt: () => this.reconnect.getAttempt(),
      isClosed: () => this.intentionallyClosed
    })
    this.streams = new RpcClientStreamRegistry({
      nextId: () => this.nextId(),
      getState: () => this.connectionState.get(),
      sendFrame: (frame) => this.sendFrame(frame)
    })
    this.requests = new RpcClientRequestTracker({
      nextId: () => this.nextId(),
      getState: () => this.connectionState.get(),
      waitForConnected: (timeoutMs) => this.waitForConnected(timeoutMs),
      sendFrame: (frame) => this.sendFrame(frame)
    })
    this.liveness = new RpcSessionLivenessWatchdog({
      transport: 'direct',
      sendProbe: (identity) => identity === this.livenessSession && this.sendLivenessProbe(),
      terminate: (identity) => {
        if (identity === this.livenessSession && this.socketSession === this.livenessSession) {
          this.socketClose.forceClose(this.livenessSession)
        }
      },
      onTimeout: this.connectionLog.livenessTimeout
    })
    this.socketFactory = new RpcClientSocketFactory({
      deviceToken,
      serverPublicKeyB64,
      getCurrentSocket: () => this.socketSession?.socket ?? null,
      getState: () => this.getState(),
      getReconnectAttempt: () => this.getReconnectAttempt(),
      getLastConnectedAt: () => this.getLastConnectedAt(),
      isIntentionallyClosed: () => this.intentionallyClosed,
      emitLog: this.connectionLog.emit,
      onHandshakeStarted: () => this.connectionState.publish('handshaking'),
      onAuthenticated: (session) => this.handleAuthenticated(session),
      onAuthRejected: (reason) => this.authenticationRetry.reject(reason),
      onRpcResponse: (response) => this.handleRpcResponse(response),
      onBinary: (bytes) => this.streams.handleBinary(bytes),
      onAuthenticatedInbound: (session) => this.liveness.noteAuthenticatedInbound(session),
      onClosed: (session, closeCode) => this.socketClose.handle(session, closeCode),
      onForcedClose: (session) => this.socketClose.forceClose(session)
    })
    this.authenticationRetry = new RpcClientAuthenticationRetry({
      endpoint,
      stopLiveness: () => this.stopLiveness(),
      emitWarning: (message, detail) =>
        this.connectionLog.emit('warn', message, detail, { code: 'authentication-rejected' }),
      retry: (reason) => this.retryAuthentication(reason),
      latchFailure: (reason) => this.latchAuthenticationFailure(reason)
    })
    this.socketClose = new RpcClientSocketCloseController({
      connectionState: this.connectionState,
      reconnect: this.reconnect,
      requests: this.requests,
      streams: this.streams,
      socketFactory: this.socketFactory,
      authenticationRetry: this.authenticationRetry,
      getCurrentSession: () => this.socketSession,
      clearCurrentSession: () => (this.socketSession = null),
      getAuthenticationGeneration: () => this.authenticationGeneration,
      isIntentionallyClosed: () => this.intentionallyClosed,
      stopLiveness: (session) => {
        if (this.livenessSession === session) {
          this.stopLiveness()
        }
      },
      emitWarning: (message, detail, evidence) =>
        this.connectionLog.emit('warn', message, detail, evidence)
    })
    this.openConnection()
  }

  sendRequest(
    method: string,
    params?: unknown,
    options?: SendRequestOptions
  ): Promise<RpcResponse> {
    return this.requests.sendRequest(method, params, options)
  }

  subscribe(
    method: string,
    params: unknown,
    onData: RpcStreamingListener,
    options?: RpcStreamSubscribeOptions
  ): () => void {
    return this.streams.subscribe(method, params, onData, options)
  }

  updateTerminalSubscriptionViewport(
    terminal: string,
    viewport: { cols: number; rows: number }
  ): void {
    this.streams.updateTerminalViewport(terminal, viewport)
  }

  getState(): ConnectionState {
    return this.connectionState.get()
  }

  getReconnectAttempt(): number {
    return this.reconnect.getAttempt()
  }

  getLastConnectedAt(): number | null {
    return this.connectionState.getLastConnectedAt()
  }

  getLastInboundAt = (): number | null => this.liveness.getLastInboundAt() || null

  onStateChange(listener: (state: ConnectionState) => void): () => void {
    return this.connectionState.addListener(listener)
  }

  async setClientHostedBrowserRows(enabled: boolean): Promise<void> {
    if (enabled === this.clientHostedBrowserRows) {
      return
    }
    this.clientHostedBrowserRows = enabled
    if (this.getState() === 'connected') {
      try {
        await settleMobileRuntimeCapabilities(
          (method, params) => this.requests.sendAuthenticatedRequest(method, params, 5_000),
          enabled
        )
      } catch {
        // Reconnect negotiates the latest capability before publishing the connection.
      }
    }
  }

  // The watchdog starts before capability negotiation, when a probe cannot be written yet.
  readonly probeLivenessNow = (): void =>
    void (this.getState() === 'connected' && this.liveness.probeCurrentDecisively())

  notifyForeground(reason?: ForegroundNudgeReason): void {
    if (this.intentionallyClosed) {
      return
    }
    if (this.getState() === 'connected') {
      console.log('[net] foreground — probing live connection')
      if (this.livenessSession) {
        if (reason === 'network-change') {
          this.liveness.probeNow(
            this.livenessSession,
            NETWORK_CHANGE_PROBE_MS,
            isTailscaleEndpoint(this.endpoint) ? 2 : 1
          )
        } else {
          this.liveness.probeNow(this.livenessSession)
        }
      }
      return
    }
    const now = Date.now()
    if (reason === 'network-change' && this.lastNetworkChangeRedialAt !== null) {
      const sinceRedial = now - this.lastNetworkChangeRedialAt
      if (sinceRedial >= 0 && sinceRedial < NETWORK_CHANGE_REDIAL_INTERVAL_MS) {
        return
      }
    }
    const dialing = this.socketSession
    const dialAgeMs = now - this.socketFactory.getDialStartedAt()
    let abandoned = false
    if (dialing && isStaleForegroundDial(this.getState(), dialAgeMs)) {
      console.log('[net] foreground — abandoning stale dial', {
        state: this.getState(),
        dialAgeMs
      })
      this.socketClose.forceClose(dialing)
      abandoned = true
    }
    if (this.getState() === 'reconnecting') {
      console.log('[net] foreground — restarting reconnect loop', {
        attempt: this.getReconnectAttempt(),
        hadTimer: this.reconnect.hasTimer()
      })
      if (reason === 'network-change') {
        this.lastNetworkChangeRedialAt = now
      }
      this.reconnect.redialNow(!abandoned && reason !== 'network-change')
    }
  }

  close(): void {
    this.intentionallyClosed = true
    this.reconnect.cancel()
    const session = this.socketSession
    session?.clearTimers()
    if (this.livenessSession) {
      this.liveness.stop(this.livenessSession)
      this.livenessSession = null
    }
    session?.close()
    this.socketSession = null
    session?.clearKey()
    this.connectionState.publish('disconnected')
    this.requests.rejectAll('Client closed', { deliveryUnknown: true })
  }

  private openConnection(): void {
    if (this.intentionallyClosed) {
      return
    }
    this.connectionState.publish('connecting')
    this.addressProbe = undefined
    const next = this.nextDirectDial
    this.nextDirectDial = undefined
    this.socketSession = this.socketFactory.open(
      next && Date.now() < next.expiresAt ? next.endpoint : this.endpoint
    )
  }

  private handleAuthenticated(session: RpcClientSocketSession): void {
    this.livenessSession = session
    this.liveness.start(session)
    const generation = ++this.authenticationGeneration
    negotiateMobileRuntimeCapabilities({
      sendRequest: (method, params) =>
        this.requests.sendAuthenticatedRequest(method, params, 5_000),
      readClientHostedRows: () => this.clientHostedBrowserRows,
      current: () => this.socketSession === session && this.authenticationGeneration === generation,
      onReady: () => {
        this.reconnect.authenticated()
        this.lastNetworkChangeRedialAt = null
        this.authenticationRetry.accepted()
        this.connectionState.publish('connected')
        this.connectionLog.connected()
        this.streams.replayAfterAuthentication()
        if (this.options.followDirectAddress && session.isAuthenticatedV2()) {
          this.liveness.probeNow(session)
        }
      },
      onFailure: () => this.socketClose.forceClose(session)
    })
  }

  private handleRpcResponse(response: RpcResponse): void {
    if (response.id.startsWith(LIVENESS_REQUEST_ID_PREFIX)) {
      const probe = this.addressProbe
      if (probe?.id === response.id) {
        this.addressProbe = undefined
        this.nextDirectDial = undefined
        if (Date.now() < probe.expiresAt) {
          this.recordAdvertisedAddress(response)
        }
      }
      return
    }
    if (!response.ok && response.error.code === 'unauthorized') {
      // Settle this correlated refusal before marking other written requests unknown.
      this.requests.resolve(response)
      return this.authenticationRetry.reject(AUTH_REJECTED)
    }
    if (!this.streams.handleResponse(response)) {
      this.requests.resolve(response)
    }
  }

  private stopLiveness(): void {
    if (this.livenessSession) {
      this.liveness.stop(this.livenessSession)
      this.livenessSession = null
    }
  }

  private retryAuthentication(reason: string): void {
    this.nextDirectDial = undefined
    const closing = this.socketSession
    this.socketSession = null
    closing?.clearKey()
    this.streams.markForReplay()
    this.requests.rejectAll(reason, { deliveryUnknown: true })
    closing?.close()
    this.connectionState.publish('reconnecting')
    this.reconnect.schedule()
  }

  private latchAuthenticationFailure(reason: string): void {
    this.intentionallyClosed = true
    this.socketSession?.close()
    this.socketSession = null
    this.connectionState.publish('auth-failed')
    this.requests.rejectAll(reason, { deliveryUnknown: true })
  }

  // The one place a direct request gains its credential and its caller's envelope.
  private sendFrame(frame: RpcRequestFrame): boolean {
    if (this.socketSession) {
      return this.socketSession.sendEncrypted(buildDirectRpcWireRequest(frame, this.deviceToken))
    }
    console.log('[net] sendEncrypted FAILED — channel not ready', {
      hasWs: false,
      hasKey: false,
      state: this.getState()
    })
    return false
  }

  private sendLivenessProbe(): boolean {
    if (this.getState() !== 'connected') {
      return false
    }
    const id = `${LIVENESS_REQUEST_ID_PREFIX}${this.nextId()}`
    const sent = this.sendFrame({ id, method: 'status.get' })
    if (sent && this.options.followDirectAddress && this.socketSession?.isAuthenticatedV2()) {
      this.addressProbe = { id, expiresAt: Date.now() + LIVENESS_PROBE_TIMEOUT_MS }
    }
    return sent
  }

  private recordAdvertisedAddress(response: RpcResponse): void {
    if (
      !response.ok ||
      typeof response.result !== 'object' ||
      response.result === null ||
      !('deviceScope' in response.result) ||
      response.result.deviceScope !== 'mobile' ||
      !('directAddresses' in response.result)
    ) {
      return
    }
    const addresses: unknown = response.result.directAddresses
    if (!Array.isArray(addresses) || addresses.length > 8) {
      return
    }
    const candidate = addresses.find(
      (value): value is string =>
        typeof value === 'string' &&
        value !== this.endpoint &&
        compatibleMobileDirectEndpoint(this.endpoint, value)
    )
    // Why: only the next dial may use this session's fresh hint; it must prove the same key again.
    if (candidate) {
      this.nextDirectDial = {
        endpoint: candidate,
        expiresAt: Date.now() + DIRECT_ADDRESS_MAX_AGE_MS
      }
    }
  }

  private waitForConnected(timeoutMs?: number): Promise<void> {
    if (
      this.getState() === 'reconnecting' &&
      this.getReconnectAttempt() >= RPC_RECONNECT_ATTEMPT_LIMIT
    ) {
      return Promise.reject(new Error('Connection retry limit reached'))
    }
    return this.connectionState.waitForConnected(timeoutMs)
  }

  private nextId(): string {
    return `rpc-${++this.requestCounter}-${Date.now()}`
  }
}
