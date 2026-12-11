import type { WebSocket } from 'ws'
import { callerScopeOf, devicePrincipalOf } from '../device-principal'
import { registerSocketDeviceKey } from './runtime-rpc-device-key-registration'
import { exchangeSocketPairingTicket } from './runtime-rpc-pairing-ticket-exchange'
import type { AuthenticatedMobileSocket } from '../rpc/mobile-socket-wiring'
import type { RpcRequest } from '../rpc/core'
import type { WebSocketTransport } from '../rpc/ws-transport'
import { RuntimeRpcMobileDevices } from './runtime-rpc-mobile-devices'
import { classifyRuntimeLongPoll } from './runtime-rpc-long-poll'
import { mayAwaitApproval } from '../rpc/public-contract-gate'
import type { RpcBinarySender } from '../rpc/rpc-binary-sender'
import { limitRuntimeRpcReplySize } from './runtime-rpc-reply-size-limit'
import { injectDeviceScope } from './runtime-rpc-device-scope-stamp'
import { readMobileDirectAddresses } from './runtime-rpc-direct-addresses'
import { MOBILE_DIRECT_ADDRESS_CAPABILITY } from '../../../shared/mobile-direct-address'
import { RuntimeRpcStagedReplies } from './runtime-rpc-staged-replies'
import { MOBILE_RPC_METHOD_ALLOWLIST } from './runtime-rpc-mobile-method-allowlist'
import { MOBILE_RPC_METHOD_ROUTES } from './runtime-rpc-mobile-method-routing'
import { parseExecutionHostId } from '../../../shared/execution-host'
import { recordChatProviderIdentity } from '../device-registry-chat-provider-identity'
import { errorResponse, successResponse } from '../rpc/errors'
import {
  RUNTIME_RPC_READ_STAGED_REPLY_METHOD,
  RUNTIME_RPC_REPLY_STAGED_CODE,
  RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY,
  RuntimeRpcReadStagedReplyParamsSchema
} from '../../../shared/runtime-rpc-staged-reply'

export class RuntimeRpcWebSocketDispatch extends RuntimeRpcMobileDevices {
  protected readonly stagedReplies = new RuntimeRpcStagedReplies()

  // Why: a phone names a server's workspace with `executionHost`; this desktop reaches only itself and
  // its SSH targets, so any other target is an error, never a silent local run.
  // Returns true once the request was answered with an error.
  private refuseUnreachableExecutionHost(
    request: RpcRequest,
    reply: (response: string) => void
  ): boolean {
    const { executionHost } = request
    if (executionHost === undefined) {
      return false
    }
    const target = parseExecutionHostId(typeof executionHost === 'string' ? executionHost : null)
    if (target?.kind === 'local' || target?.kind === 'ssh') {
      return false
    }
    // Why: the phone tags every call on a workspace screen; only this Mac's routing table decides.
    if (target && MOBILE_RPC_METHOD_ROUTES.get(request.method) !== 'execution-host') {
      return false
    }
    const error = target
      ? this.buildError(
          request.id,
          'remote_runtime_unavailable',
          'This computer does not relay to servers'
        )
      : this.buildError(request.id, 'invalid_argument', 'Invalid executionHost')
    reply(JSON.stringify(error))
    return true
  }

  // Why: WebSocket dispatch is streaming (multiple responses) and auths via per-device tokens, not the shared token.
  protected async handleWebSocketMessage(
    rawMessage: string,
    reply: (response: string) => void,
    sendBinary: RpcBinarySender,
    wsTransport?: WebSocketTransport,
    ws?: WebSocket,
    authenticatedDeviceToken?: string | null,
    authenticatedSocket?: AuthenticatedMobileSocket
  ): Promise<void> {
    let request: RpcRequest
    try {
      request = JSON.parse(rawMessage) as RpcRequest
    } catch {
      reply(JSON.stringify(this.buildError('unknown', 'bad_request', 'Invalid JSON request')))
      return
    }

    if (typeof request.id !== 'string' || request.id.length === 0) {
      reply(JSON.stringify(this.buildError('unknown', 'bad_request', 'Missing request id')))
      return
    }
    if (typeof request.method !== 'string' || request.method.length === 0) {
      reply(JSON.stringify(this.buildError(request.id, 'bad_request', 'Missing RPC method')))
      return
    }

    const requestToken =
      typeof (request as Record<string, unknown>).deviceToken === 'string'
        ? ((request as Record<string, unknown>).deviceToken as string)
        : null
    // Why: a keyed socket proved no token, so any request token is a mismatch.
    const boundToken = authenticatedSocket
      ? (authenticatedSocket.device.deviceToken ?? null)
      : authenticatedDeviceToken
    if (requestToken && (authenticatedSocket || boundToken) && requestToken !== boundToken) {
      reply(JSON.stringify(this.buildError(request.id, 'unauthorized', 'Device token mismatch')))
      return
    }
    // Why: E2EE already authenticated the channel; authorize by that bound identity, not a repeated request field.
    const token = boundToken ?? requestToken
    if (!token && !authenticatedSocket) {
      reply(JSON.stringify(this.buildError(request.id, 'unauthorized', 'Missing device token')))
      return
    }
    // Why: an authenticated socket stays bound to the device and credential revision it proved;
    // a revoke or credential change refuses its next request even before the socket closes.
    const device = authenticatedSocket
      ? this.deviceRegistry?.resolveAuthenticatedPrincipal(authenticatedSocket.device)
      : this.deviceRegistry?.validateToken(token ?? '')
    if (!device) {
      reply(JSON.stringify(this.buildError(request.id, 'unauthorized', 'Invalid device token')))
      return
    }
    const principal = devicePrincipalOf(device)
    // Why: the dispatcher enforces this scope's permissions; it never trusts a request field.
    const callerScope = callerScopeOf(device)

    if (
      device.scope === 'mobile' &&
      MOBILE_RPC_METHOD_ALLOWLIST.has(request.method) &&
      this.refuseUnreachableExecutionHost(request, reply)
    ) {
      return
    }

    // Why: bind the device to this socket so ws.on('close') knows which client disconnected.
    if (wsTransport && ws) {
      wsTransport.setClientId(ws, principal.deviceId)
    }

    const canStage =
      principal.scope === 'runtime' &&
      authenticatedSocket?.clientCapabilities.includes(RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY)
    if (request.method === RUNTIME_RPC_READ_STAGED_REPLY_METHOD) {
      const params = RuntimeRpcReadStagedReplyParamsSchema.safeParse(request.params)
      const text =
        canStage && !this.stopping && params.success
          ? this.stagedReplies.read(principal, params.data)
          : null
      const response =
        text === null
          ? this.buildError(
              request.id,
              'not_found',
              'That staged reply is gone. Run the command again.'
            )
          : successResponse(request.id, { runtimeId: this.runtime.getRuntimeId() }, { text })
      reply(JSON.stringify(response))
      return
    }

    // Why: a call parked on an approval prompt holds its socket as long as a long-poll, so it spends the same capacity.
    const longPoll = classifyRuntimeLongPoll(request) ?? (mayAwaitApproval(request) ? 'wait' : null)
    const rejection = this.admitLongPoll(longPoll, device.deviceId)
    if (rejection) {
      reply(JSON.stringify(this.buildError(request.id, 'runtime_busy', rejection)))
      return
    }

    const abortRegistration = ws ? this.registerWebSocketDispatchAbort(ws) : null

    // Why: older pairings may lack scope metadata, so stamp the authenticated scope onto status.get.
    const boundedReply = limitRuntimeRpcReplySize(
      request.id,
      reply,
      (id, code, message) => this.buildError(id, code, message),
      canStage
        ? (response, bytes) => {
            const handle =
              this.stopping || abortRegistration?.signal.aborted
                ? null
                : this.stagedReplies.stage(principal, response, bytes)
            return handle
              ? errorResponse(
                  request.id,
                  { runtimeId: this.runtime.getRuntimeId() },
                  RUNTIME_RPC_REPLY_STAGED_CODE,
                  `Read this reply in parts with ${RUNTIME_RPC_READ_STAGED_REPLY_METHOD}.`,
                  handle
                )
              : null
          }
        : undefined
    )
    const listener = authenticatedSocket?.transport.listener
    const directAddresses =
      request.method === 'status.get' &&
      device.scope === 'mobile' &&
      device.followDirectAddress === true &&
      listener &&
      authenticatedSocket?.transport.transport === 'direct' &&
      authenticatedSocket.transcriptHashB64 &&
      authenticatedSocket.clientCapabilities.includes(MOBILE_DIRECT_ADDRESS_CAPABILITY)
        ? await readMobileDirectAddresses(listener.resolvedHost, listener.resolvedPort).catch(
            () => undefined
          )
        : undefined
    const replyForRequest =
      request.method === 'status.get'
        ? (response: string): void =>
            boundedReply(injectDeviceScope(response, device.scope, directAddresses))
        : boundedReply

    const connectionId = ws ? this.mobileSocketWiring?.getConnectionId(ws) : undefined
    try {
      await this.dispatcher.dispatchStreaming(request, replyForRequest, {
        // Why: the validated credential preserves existing federation ownership without trusting request fields.
        authenticatedCallerFingerprint: principal.callerFingerprint,
        connectionId,
        clientId: principal.clientId,
        pairedDeviceId: device.deviceId,
        pairedDeviceParentId: device.parentDeviceId,
        // Why: gates the mobile-only payload diet so full-screen web/desktop clients aren't truncated.
        clientKind: device.scope,
        callerScope,
        clientCapabilities: authenticatedSocket?.clientCapabilities,
        authenticatedCredential: token ?? undefined,
        updateClientCapabilities:
          authenticatedSocket && device.scope === 'mobile'
            ? (clientCapabilities) => {
                authenticatedSocket.clientCapabilities = clientCapabilities
                recordChatProviderIdentity(
                  this.deviceRegistry,
                  authenticatedSocket.device.deviceId,
                  clientCapabilities
                )
              }
            : undefined,
        deviceSelf:
          authenticatedSocket && this.deviceRegistry
            ? {
                registerDeviceKey: (params) =>
                  registerSocketDeviceKey(this.deviceRegistry!, authenticatedSocket, params),
                exchangePairingTicket: (params) =>
                  exchangeSocketPairingTicket(this.deviceRegistry!, authenticatedSocket, params)
              }
            : undefined,
        delegatedMobileDevices:
          device.scope === 'runtime'
            ? { sync: (phones) => this.syncDelegatedMobileDevices(device.deviceId, phones) }
            : undefined,
        signal: abortRegistration?.signal,
        sendBinary,
        registerBinaryStreamHandler: (streamId, handler) =>
          this.registerBinaryStreamHandler(connectionId, streamId, handler),
        registerBinaryMessageHandler: (handler) =>
          this.registerBinaryMessageHandler(connectionId, handler)
      })
    } finally {
      abortRegistration?.dispose()
      this.releaseLongPoll(longPoll, device.deviceId)
    }
  }
}
