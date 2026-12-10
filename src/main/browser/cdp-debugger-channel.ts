import { WebSocket } from 'ws'
import type { WebContents } from 'electron'
import { acquireElectronDebugger, type ElectronDebuggerLease } from './electron-debugger-lease'
import type { CdpClientResponseWriter } from './cdp-client-response-writer'
import type { CdpSyntheticSessionRegistry } from './cdp-synthetic-session-registry'
import { sendGuestCdpCommand } from './guest-cdp-command'
import { isQuirkyFrameSessionTraffic } from './guest-focused-frame-route'
import { isAccessibilityTreeMethod, maskPasswordAxTreeResult } from './password-ax-mask'
import {
  cancelOwnerDescribeProbeWaiters,
  runBoundedNativeDescribeNode,
  syncDescribeProbeBudgetAfterLeaseRelease
} from './cdp-describe-probe-budget'
import { assertRemoteCliPageAccess } from './remote-cli-page-admission'

/**
 * The IO boundary with webContents.debugger: lease-based attach, event fan-out to
 * the websocket client, detach teardown, and generic command forwarding.
 */
export class CdpDebuggerChannel {
  private nativeDebugger: WebContents['debugger'] | null = null
  private debuggerMessageHandler: ((...args: unknown[]) => void) | null = null
  private debuggerDetachHandler: ((...args: unknown[]) => void) | null = null
  private debuggerLease: ElectronDebuggerLease | null = null
  private attached = false
  private readonly describeProbeOwner = Symbol('cdp-debugger-channel')

  constructor(
    private readonly webContents: WebContents,
    private readonly responder: CdpClientResponseWriter,
    private readonly sessions: CdpSyntheticSessionRegistry,
    private readonly getClient: () => WebSocket | null,
    private readonly onDetached: () => void
  ) {}

  async attachDebugger(): Promise<void> {
    if (this.attached) {
      return
    }
    let lease: ElectronDebuggerLease
    try {
      lease = acquireElectronDebugger(this.webContents)
    } catch {
      throw new Error('Could not attach debugger. DevTools may already be open for this tab.')
    }
    const dbg = this.webContents.debugger
    this.nativeDebugger = dbg
    this.debuggerLease = lease
    this.attached = true

    this.debuggerMessageHandler = (_event: unknown, ...rest: unknown[]) => {
      const [method, params, sessionId] = rest as [
        string,
        Record<string, unknown>,
        string | undefined
      ]
      // Why: Quirky's own frame sessions (focused cross-site frame input) were never asked for by
      // the agent's client; their events would describe sessions it does not know.
      if (isQuirkyFrameSessionTraffic(this.webContents, method, params, sessionId || undefined)) {
        return
      }
      const client = this.getClient()
      if (!client || client.readyState !== WebSocket.OPEN) {
        return
      }
      // Why: Electron passes empty string (not undefined) for root-session events, but
      // agent-browser filters events by the sessionId from Target.attachToTarget.
      const msg: Record<string, unknown> = { method, params }
      msg.sessionId = sessionId || this.sessions.primarySessionId
      this.responder.send(msg, client)
    }
    this.debuggerDetachHandler = () => {
      this.detachDebugger()
      this.onDetached()
    }
    dbg.on('message', this.debuggerMessageHandler)
    dbg.on('detach', this.debuggerDetachHandler)

    try {
      await dbg.sendCommand('Page.enable', {})
    } catch {
      /* The page domain may not be ready yet. */
    }
    if (this.debuggerLease !== lease) {
      throw new Error('Browser debugger was detached during startup')
    }
    if (this.webContents.isDestroyed() || !dbg.isAttached()) {
      this.detachDebugger()
      throw new Error('Browser tab is no longer available')
    }
  }

  detachDebugger(): void {
    const dbg = this.nativeDebugger
    const messageHandler = this.debuggerMessageHandler
    const detachHandler = this.debuggerDetachHandler
    const lease = this.debuggerLease
    this.nativeDebugger = null
    this.debuggerMessageHandler = null
    this.debuggerDetachHandler = null
    this.debuggerLease = null
    this.attached = false
    this.cancelPendingDescribeProbes()
    try {
      if (messageHandler) {
        dbg?.removeListener('message', messageHandler)
      }
      if (detachHandler) {
        dbg?.removeListener('detach', detachHandler)
      }
    } finally {
      lease?.release()
      syncDescribeProbeBudgetAfterLeaseRelease(this.webContents)
    }
  }

  sendDebuggerCommand(
    method: string,
    params: Record<string, unknown>,
    sessionId?: string
  ): Promise<unknown> {
    return sessionId
      ? sendGuestCdpCommand(this.webContents, method, params, sessionId)
      : sendGuestCdpCommand(this.webContents, method, params)
  }

  cancelPendingDescribeProbes(): void {
    cancelOwnerDescribeProbeWaiters(this.webContents, this.describeProbeOwner)
  }

  forwardCommand(
    client: WebSocket,
    clientId: number,
    method: string,
    params: Record<string, unknown>,
    msgSessionId?: string
  ): void {
    if (this.webContents.isDestroyed()) {
      this.responder.sendError(clientId, 'Browser tab is no longer available', client)
      return
    }
    const sessionId = this.sessions.resolveDebuggerSessionId(msgSessionId)
    try {
      const reply = this.sendDebuggerCommand(method, params, sessionId)
      const isActive = (): boolean => this.attached && this.responder.isActiveClient(client)
      const result = isAccessibilityTreeMethod(method)
        ? reply
            .then((value) =>
              maskPasswordAxTreeResult(
                value,
                (backendNodeId) =>
                  runBoundedNativeDescribeNode({
                    webContents: this.webContents,
                    owner: this.describeProbeOwner,
                    isActive,
                    sendDescribe: () =>
                      this.sendDebuggerCommand('DOM.describeNode', { backendNodeId }, sessionId)
                  }),
                { isCancelled: () => !isActive() }
              )
            )
            .then((value) => {
              if (isActive()) {
                assertRemoteCliPageAccess(this.webContents.id)
              }
              return value
            })
        : reply
      void result.then(
        (value) => {
          if (isActive()) {
            this.responder.sendResult(clientId, value, client)
          }
        },
        (error: unknown) => {
          if (isActive()) {
            this.responder.sendError(
              clientId,
              error instanceof Error ? error.message : String(error),
              client
            )
          }
        }
      )
    } catch (err) {
      this.responder.sendError(clientId, err instanceof Error ? err.message : String(err), client)
    }
  }
}
