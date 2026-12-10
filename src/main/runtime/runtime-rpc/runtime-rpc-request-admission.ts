import type { RuntimeMetadata } from '../../../shared/runtime-bootstrap'
import { writeRuntimeMetadata } from '../runtime-metadata'
import type { UnixSocketMessageContext } from '../rpc/unix-socket-transport'
import type { PairingOffersRpcContext, RpcRequest, RpcResponse } from '../rpc/core'
import { errorResponse, successResponse } from '../rpc/errors'
import { publicSpecForMethod } from '../../../shared/public-rpc/public-methods'
import { RuntimeRpcBinaryRouting } from './runtime-rpc-binary-routing'
import { classifyRuntimeLongPoll, type RuntimeLongPollClass } from './runtime-rpc-long-poll'
import { mayAwaitApproval } from '../rpc/public-contract-gate'
import { OWNER_RPC_CALLER_SCOPE, type RpcCallerScope } from '../rpc/rpc-caller-scope'

// Why: a caller abort must not interrupt a saved Linear key or workspace mid-write; issue writes keep
// the signal and report linear_write_unconfirmed when they can't confirm.
const LINEAR_SETTINGS_METHODS = new Set([
  'linear.connect',
  'linear.disconnect',
  'linear.selectWorkspace'
])

export function forwardsLinearCallerAbort(method: string): boolean {
  return method.startsWith('linear.') && !LINEAR_SETTINGS_METHODS.has(method)
}

// Why: layout.subscribe is an internal method, yet `quirky layout get` reads its stream over the local socket.
const LOCAL_SOCKET_STREAMING_METHODS: ReadonlySet<string> = new Set(['layout.subscribe'])

/** Whether the local socket answers this method with a frame stream instead of one reply. */
export function streamsOnLocalSocket(method: string): boolean {
  return (
    publicSpecForMethod(method)?.streaming === true || LOCAL_SOCKET_STREAMING_METHODS.has(method)
  )
}

// Why: short calls that stop on disconnect without long-poll keepalives or admission slots.
const DISCONNECT_FORWARDED_METHODS = new Set(['browser.eval', 'browser.openUrl'])

export class RuntimeRpcRequestAdmission extends RuntimeRpcBinaryRouting {
  // Why: Unix socket dispatch is one-shot and auths via the shared token from the 0o600 metadata file. See §3.1.
  protected async handleMessage(
    rawMessage: string,
    context?: UnixSocketMessageContext
  ): Promise<RpcResponse> {
    // Why: the transport sends an empty message when a client exceeds max size, then closes the connection.
    if (!rawMessage) {
      return this.buildError('unknown', 'request_too_large', 'RPC request exceeds the maximum size')
    }

    const parsed = this.parseAndAuth(rawMessage)
    if ('error' in parsed) {
      return parsed.error
    }
    const { request, callerScope } = parsed

    // Why: only streaming methods that agents and the CLI reach open a stream on the socket; every other method stays one reply.
    const beginStream = streamsOnLocalSocket(request.method) ? context?.beginStream : undefined
    const streaming = beginStream !== undefined
    // Why: a call parked on an approval prompt holds the socket as long as a long-poll, and must die with it.
    const awaitsApproval = mayAwaitApproval(request)
    // Why: a stream or an approval wait holds its connection as long as a long-poll does, so it spends the same capacity.
    const longPoll =
      classifyRuntimeLongPoll(request) ?? (streaming || awaitsApproval ? 'wait' : null)
    const rejection = this.admitLongPoll(longPoll)
    if (rejection) {
      return this.buildError(request.id, 'runtime_busy', rejection)
    }
    if (longPoll) {
      // Why: arm keepalive only for long-polls; short RPCs never create the setInterval. See §3.1.
      context?.startKeepalive()
    }

    try {
      if (beginStream) {
        await this.dispatcher.dispatchStreaming(request, beginStream(), {
          signal: context?.signal,
          callerScope,
          pairingOffers: callerScope.kind === 'owner' ? this.ownerPairingOffers() : undefined
        })
        // Why: the transport drops this reply, since the stream already wrote its own frames and end marker.
        return successResponse(
          request.id,
          { runtimeId: this.runtime.getRuntimeId() },
          { type: 'end' }
        )
      }
      return await this.dispatcher.dispatch(request, {
        signal:
          longPoll ||
          awaitsApproval ||
          DISCONNECT_FORWARDED_METHODS.has(request.method) ||
          forwardsLinearCallerAbort(request.method)
            ? context?.signal
            : undefined,
        callerScope,
        pairingOffers: callerScope.kind === 'owner' ? this.ownerPairingOffers() : undefined
      })
    } finally {
      this.releaseLongPoll(longPoll)
    }
  }

  // Why: pairing lives above this class in the server chain; RuntimeRpcMobilePairing provides it.
  protected ownerPairingOffers(): PairingOffersRpcContext | undefined {
    return undefined
  }

  // Why: one fence for both transports — the total cap protects short RPCs, the ask
  // sub-cap protects terminal.wait / check --wait from slow reply-blocked asks.
  // Returns the rejection message, or null once the slot is reserved.
  protected admitLongPoll(
    longPoll: RuntimeLongPollClass | null,
    pairedDeviceId?: string
  ): string | null {
    if (!longPoll) {
      return null
    }
    if (this.activeLongPolls >= this.longPollCap) {
      return 'long-poll capacity reached; retry with backoff'
    }
    if (
      (longPoll === 'ask' || longPoll === 'browser-host') &&
      this.activeAskLongPolls + this.activeBrowserHostLongPolls >= this.specializedLongPollCap
    ) {
      return longPoll === 'ask'
        ? 'orchestration.ask capacity reached; retry with backoff'
        : 'browser-host capacity reached; retry with backoff'
    }
    if (longPoll === 'ask' && this.activeAskLongPolls >= this.askLongPollCap) {
      return 'orchestration.ask capacity reached; retry with backoff'
    }
    if (
      longPoll === 'browser-host' &&
      (this.activeBrowserHostLongPolls >= this.browserHostLongPollCap ||
        (pairedDeviceId !== undefined &&
          (this.activeBrowserHostLongPollsByDevice.get(pairedDeviceId) ?? 0) >=
            this.browserHostLongPollCapPerDevice))
    ) {
      return 'browser-host capacity reached; retry with backoff'
    }
    this.activeLongPolls += 1
    if (longPoll === 'ask') {
      this.activeAskLongPolls += 1
    } else if (longPoll === 'browser-host') {
      this.activeBrowserHostLongPolls += 1
      if (pairedDeviceId !== undefined) {
        this.activeBrowserHostLongPollsByDevice.set(
          pairedDeviceId,
          (this.activeBrowserHostLongPollsByDevice.get(pairedDeviceId) ?? 0) + 1
        )
      }
    }
    return null
  }

  protected releaseLongPoll(longPoll: RuntimeLongPollClass | null, pairedDeviceId?: string): void {
    if (!longPoll) {
      return
    }
    this.activeLongPolls = Math.max(0, this.activeLongPolls - 1)
    if (longPoll === 'ask') {
      this.activeAskLongPolls = Math.max(0, this.activeAskLongPolls - 1)
    } else if (longPoll === 'browser-host') {
      this.activeBrowserHostLongPolls = Math.max(0, this.activeBrowserHostLongPolls - 1)
      if (pairedDeviceId !== undefined) {
        const remaining = (this.activeBrowserHostLongPollsByDevice.get(pairedDeviceId) ?? 1) - 1
        if (remaining > 0) {
          this.activeBrowserHostLongPollsByDevice.set(pairedDeviceId, remaining)
        } else {
          this.activeBrowserHostLongPollsByDevice.delete(pairedDeviceId)
        }
      }
    }
  }

  protected parseAndAuth(
    rawMessage: string
  ): { request: RpcRequest; callerScope: RpcCallerScope } | { error: RpcResponse } {
    let request: RpcRequest
    try {
      request = JSON.parse(rawMessage) as RpcRequest
    } catch {
      return { error: this.buildError('unknown', 'bad_request', 'Invalid JSON request') }
    }

    if (typeof request.id !== 'string' || request.id.length === 0) {
      return { error: this.buildError('unknown', 'bad_request', 'Missing request id') }
    }
    if (typeof request.method !== 'string' || request.method.length === 0) {
      return { error: this.buildError(request.id, 'bad_request', 'Missing RPC method') }
    }
    if (typeof request.authToken !== 'string' || request.authToken.length === 0) {
      return { error: this.buildError(request.id, 'unauthorized', 'Missing auth token') }
    }
    if (request.authToken === this.authToken) {
      return { request, callerScope: OWNER_RPC_CALLER_SCOPE }
    }
    return { error: this.buildError(request.id, 'unauthorized', 'Invalid auth token') }
  }

  protected buildError(id: string, code: string, message: string): RpcResponse {
    return errorResponse(id, { runtimeId: this.runtime.getRuntimeId() }, code, message)
  }

  protected writeMetadata(): void {
    const metadata: RuntimeMetadata = {
      runtimeId: this.runtime.getRuntimeId(),
      pid: this.pid,
      transports: this.transports,
      authToken: this.authToken,
      startedAt: this.runtime.getStartedAt()
    }
    writeRuntimeMetadata(this.userDataPath, metadata)
  }
}
