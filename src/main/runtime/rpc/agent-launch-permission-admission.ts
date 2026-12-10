import { isAgentChatPermissionMode } from '../../../shared/agent-chat-permission-mode'
import { InvalidArgumentError, type RpcContext } from './core'

export function isPairedLaunchCaller(
  context: Pick<RpcContext, 'caller' | 'pairedDeviceId' | 'clientKind'>
): boolean {
  return (
    context.caller?.kind === 'paired-device' ||
    (!context.caller && (context.pairedDeviceId !== undefined || context.clientKind !== undefined))
  )
}

export function assertRpcLaunchPermissionMode(
  context: Pick<RpcContext, 'caller' | 'pairedDeviceId' | 'clientKind'>,
  mode: unknown
): void {
  if (mode === undefined) {
    return
  }
  if (mode !== 'plan' && !isAgentChatPermissionMode(mode)) {
    throw new InvalidArgumentError('Unknown launch permission mode.')
  }
  if (isPairedLaunchCaller(context) && mode === 'full-access') {
    throw new InvalidArgumentError('Paired clients cannot launch an agent with Full access.')
  }
}
