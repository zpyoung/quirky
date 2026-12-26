import type { RpcContext } from './core'

/** Whether an agent's own terminal or chat is behind the call, as far as the host can tell. */
export function comesFromAgent(context: RpcContext): boolean {
  const evidence = context.orchestrationCompatibilityEvidence
  return Boolean(evidence?.agentSessionId || context.runtime.verifiedTerminalAgent(evidence))
}

/** Only the CLI a person runs: paired devices, the avatar and agents are refused. */
export function refuseAllButLocalPerson(context: RpcContext): void {
  if (context.caller?.kind !== 'local-cli' || comesFromAgent(context)) {
    throw new Error('scope_denied')
  }
}
