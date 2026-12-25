import type { AgentSessionRecord } from '../../shared/agent-session-record'
import { setStructuredAgentSessionHost } from './agent-session-wire/structured-agent-session-registry'

/** Installs a host whose chat `sessionId` was started with a time limit; every other chat has none.
 *  Clear it with `setStructuredAgentSessionHost(null)`. */
export function installHostWithLimitedChat(sessionId: string): void {
  const limited: Pick<AgentSessionRecord, 'launchBounds'> = { launchBounds: { v: 1, activeMs: 1 } }
  const getRecord = (id: string) => (id === sessionId ? limited : null)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the limited-chat gate reads only a record's launch bounds.
  setStructuredAgentSessionHost({ deps: { store: { getRecord } } } as never)
}
