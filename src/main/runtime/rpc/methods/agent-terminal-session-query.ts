import type { z } from 'zod'
import type { AgentTerminalSessionParams } from '../../../../shared/rpc-contract/agent-send-wait-params'
import type { RuntimeTerminalAgentSessionQuery } from '../../../../shared/runtime-terminal-contracts'
import { OrchestrationError } from '../../orchestration/orchestration-error'
import type { RpcContext } from '../core'

type TerminalSessionRuntime = Pick<
  RpcContext['runtime'],
  'resolveTerminalAgentSession' | 'matchesTerminalAgentSession' | 'showTerminal' | 'readTerminal'
>

export async function readTerminalAgentSession(
  { id, read }: z.infer<typeof AgentTerminalSessionParams>,
  { runtime }: { runtime: TerminalSessionRuntime }
): Promise<RuntimeTerminalAgentSessionQuery> {
  const target = runtime.resolveTerminalAgentSession(id)
  if (!target || !runtime.matchesTerminalAgentSession(target.handle, id)) {
    throw unavailable()
  }
  const result = read
    ? {
        source: 'terminal-output' as const,
        output: await runtime.readTerminal(target.handle, read)
      }
    : { source: 'terminal-session' as const, terminal: await runtime.showTerminal(target.handle) }
  // The PTY can outlive the agent even when the handle itself is still valid.
  if (!runtime.matchesTerminalAgentSession(target.handle, id)) {
    throw unavailable()
  }
  return { sessionId: id, ...result }
}

function unavailable(): OrchestrationError {
  return new OrchestrationError(
    'agent_unavailable',
    'That terminal agent is not live on this host. Run quirky agent list on the host that launched it.'
  )
}
