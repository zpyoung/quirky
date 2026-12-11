import type { QuirkyRuntimeService } from '../quirky-runtime'
import { captureStructuredAgentCliSource } from '../../native-chat/structured-agent-cli-source'
import type { OrchestrationSessionCaller } from '../orchestration/orchestration-caller-identity'
import { isRegistrationFencedUnsubscribe, type RpcContext, type RpcRequest } from './core'
import { resolveRpcCallerIdentity } from './rpc-caller-identity'
import type { RpcCallerScope } from './rpc-caller-scope'

export type RpcDispatchStreamingOptions = Pick<
  RpcContext,
  | 'authenticatedCallerFingerprint'
  | 'authenticatedCredential'
  | 'connectionId'
  | 'signal'
  | 'clientId'
  | 'pairedDeviceId'
  | 'pairedDeviceParentId'
  | 'caller'
  | 'clientKind'
  | 'clientCapabilities'
  | 'updateClientCapabilities'
  | 'pairingOffers'
  | 'deviceSelf'
  | 'delegatedMobileDevices'
  | 'sendBinary'
  | 'registerBinaryStreamHandler'
  | 'registerBinaryMessageHandler'
> & {
  /** What the transport proved the caller may do; absent means this host's owner. */
  callerScope?: RpcCallerScope
}

export function rpcContextFromTransport(
  runtime: QuirkyRuntimeService,
  request: RpcRequest,
  options: RpcDispatchStreamingOptions | undefined,
  orchestrationCaller: OrchestrationSessionCaller | undefined
): RpcContext {
  return {
    runtime,
    signal: options?.signal,
    requestId: request.id,
    connectionId: options?.connectionId,
    // Session tabs always need this fence. COMPAT(terminal request-addressed unsubscribe): terminal only for phones without `requestId`.
    // Capture before middleware yields to a replacement subscribe on the same connection.
    subscriptionRegistrationVersion: isRegistrationFencedUnsubscribe(request.method)
      ? runtime.getSubscriptionRegistrationVersion()
      : undefined,
    structuredAgentCliSourceEvidence:
      request.method === 'agentSession.create'
        ? captureStructuredAgentCliSource(() => runtime.getAgentProviderSessionRows())
        : undefined,
    clientId: options?.clientId,
    pairedDeviceId: options?.pairedDeviceId,
    pairedDeviceParentId: options?.pairedDeviceParentId,
    caller: resolveRpcCallerIdentity(options),
    ...(request.publicContract === 1 ? { publicContract: 1 } : {}),
    clientKind: options?.clientKind,
    clientCapabilities: options?.clientCapabilities,
    updateClientCapabilities: options?.updateClientCapabilities,
    authenticatedCallerFingerprint: options?.authenticatedCallerFingerprint,
    authenticatedCredential: options?.authenticatedCredential,
    pairingOffers: options?.pairingOffers,
    deviceSelf: options?.deviceSelf,
    delegatedMobileDevices: options?.delegatedMobileDevices,
    sendBinary: options?.sendBinary,
    registerBinaryStreamHandler: options?.registerBinaryStreamHandler,
    registerBinaryMessageHandler: options?.registerBinaryMessageHandler,
    orchestrationCaller
  }
}
