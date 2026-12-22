import { expect } from 'vitest'
import type { AgentHookSource } from '../../shared/agent-hook-relay'
import type { AgentHookServer } from './server'
import { buildBody, postHookEvent, PANE, type Body } from './server.test-fixtures'

type RemoteEnvelope = Parameters<AgentHookServer['ingestRemote']>[0]

/** Relays one status for PANE, as a remote host would. */
export function relayStatus(
  server: AgentHookServer,
  payload: RemoteEnvelope['payload'],
  envelope: Partial<RemoteEnvelope> = {},
  connectionId = 'conn-1'
): void {
  server.ingestRemote(
    { paneKey: PANE, tabId: 'tab-1', worktreeId: 'wt-1', ...envelope, payload },
    connectionId
  )
}

export function statusRow(server: AgentHookServer, paneKey?: string) {
  const rows = server.getStatusSnapshot()
  return paneKey === undefined ? rows[0] : rows.find((entry) => entry.paneKey === paneKey)!
}

/** The baseline a renderer echoes back when it asks the host to infer from a row. */
export function baselineOf(row: ReturnType<typeof statusRow>) {
  return {
    paneKey: row.paneKey,
    baselineUpdatedAt: row.receivedAt,
    baselineStateStartedAt: row.stateStartedAt,
    baselinePrompt: row.prompt,
    baselineAgentType: row.agentType
  }
}

export function inferInterrupt(
  server: AgentHookServer,
  intent: 'ctrl-c' | 'plain-escape' = 'ctrl-c',
  overrides: Partial<Parameters<AgentHookServer['inferInterrupt']>[0]> = {}
): boolean {
  return server.inferInterrupt({ ...baselineOf(statusRow(server)), intent, ...overrides })
}

/** Posts one hook over HTTP and requires the listener to acknowledge it. */
export async function postHook(
  server: AgentHookServer,
  payload: Record<string, unknown>,
  source: AgentHookSource = 'claude',
  overrides: Partial<Body> = {}
): Promise<void> {
  const response = await postHookEvent(server, buildBody(payload, overrides), `/hook/${source}`)
  expect(response.status).toBe(204)
}
