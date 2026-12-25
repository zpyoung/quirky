import type { RpcContext } from './core'

/** Only the CLI a person runs: paired devices, the avatar and agents are refused. */
export function refuseAllButLocalPerson(context: RpcContext): void {
  const evidence = context.orchestrationCompatibilityEvidence
  if (
    context.caller?.kind !== 'local-cli' ||
    evidence?.agentSessionId ||
    context.runtime.verifiedTerminalAgent(evidence)
  ) {
    throw new Error('scope_denied')
  }
}
