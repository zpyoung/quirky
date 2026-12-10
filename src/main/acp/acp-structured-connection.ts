// The ACP agent as the adapter holds it: one connection that owns both the agent's process and its
// protocol (`createAcpAgentConnection`). Supervision, the process-tree teardown, Windows-safe
// spawning and stdio are the connection's; turns, Stop and steering are the adapter's.

import type { AcpAgentConnection, AcpAgentConnectionOptions } from './acp-agent-connection'
import type { ProviderProcessLaunch } from '../provider-process/provider-process-launch'
import type { ProviderRelayTransport } from '../provider-relay/provider-relay-transport'
import type { AcpKeptOptions } from './acp-kept-options'
import type { PromptResponse } from './generated/acp-protocol.generated'

/** What the adapter uses of a connection; tests stand in a scripted agent behind the same surface. */
export type AcpStructuredConnection = Pick<
  AcpAgentConnection,
  | 'initialize'
  | 'forkSession'
  | 'deleteSession'
  | 'start'
  | 'prompt'
  | 'cancel'
  | 'setConfigOption'
  | 'setModel'
  | 'requestExtension'
  | 'subscribe'
  | 'closed'
  | 'spawned'
  | 'pid'
  | 'exited'
  | 'stderrTail'
  | 'onExit'
  | 'pauseReading'
  | 'resumeReading'
  | 'close'
  | 'processTreeUnproven'
> & {
  readonly relay?: ProviderRelayTransport
  listSessions?: AcpAgentConnection['listSessions']
  readonly keptPrompt?: Promise<PromptResponse> | undefined
  readonly keptOptions?: AcpKeptOptions | undefined
}

export type ConnectAcpAgent<Connection = AcpStructuredConnection> = (
  launch: ProviderProcessLaunch,
  options: AcpAgentConnectionOptions
) => Connection

/** Resolves once `connection`'s process exits, `signal` aborts, or `ms` pass, whichever is first. */
export function waitForAcpExit(
  connection: AcpStructuredConnection,
  ms: number,
  signal: AbortSignal
): Promise<void> {
  if (connection.exited || signal.aborted) {
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
    connection.onExit(done)
  })
}
