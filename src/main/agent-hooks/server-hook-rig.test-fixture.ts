import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect } from 'vitest'
import type { AgentInterruptInputIntent } from '../../shared/agent-interrupt-intent'
import { AgentHookServer, _internals } from './server'
import { buildBody, PANE, postHookEvent, type Body } from './server.test-fixtures'

const servers: AgentHookServer[] = []
const directories: string[] = []

/** Registers a server so disposeHookRig stops it even when a test fails. */
export function trackServer<T extends AgentHookServer>(server: T): T {
  servers.push(server)
  return server
}

export async function startHookServer(
  options: Parameters<AgentHookServer['start']>[0] = { env: 'production' }
): Promise<AgentHookServer> {
  const server = trackServer(new AgentHookServer())
  await server.start(options)
  return server
}

export function tempDir(prefix = 'quirky-hook-rig-'): string {
  const directory = mkdtempSync(join(tmpdir(), prefix))
  directories.push(directory)
  return directory
}

export function disposeHookRig(): void {
  for (const server of servers.splice(0)) {
    server.stop()
  }
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
}

export type Post = ReturnType<typeof hookPoster>

/** Posts one provider hook over loopback and requires the fail-open 204. */
export function hookPoster(
  server: AgentHookServer,
  source = 'claude',
  payloadDefaults: Record<string, unknown> = {},
  bodyDefaults: Partial<Body> = {}
) {
  return async (payload: Record<string, unknown>, overrides: Partial<Body> = {}): Promise<void> => {
    const body = buildBody({ ...payloadDefaults, ...payload }, { ...bodyDefaults, ...overrides })
    const response = await postHookEvent(server, body, `/hook/${source}`)
    expect(response.status).toBe(204)
  }
}

export function paneRow(server: AgentHookServer, paneKey = PANE) {
  return server.getStatusSnapshotForPane(paneKey)[0]
}

/** The baseline the renderer captures from the current row before inferring anything. */
export function inferenceBaseline(server: AgentHookServer, paneKey = PANE) {
  const row = paneRow(server, paneKey)
  if (!row) {
    throw new Error('the pane has no row')
  }
  return {
    paneKey,
    baselineUpdatedAt: row.receivedAt,
    baselineStateStartedAt: row.stateStartedAt,
    baselinePrompt: row.prompt,
    baselineAgentType: row.agentType
  }
}

export function pressKey(
  server: AgentHookServer,
  intent: AgentInterruptInputIntent,
  presses = 1
): boolean {
  return server.inferInterrupt({
    ...inferenceBaseline(server),
    intent,
    ...(presses > 1 ? { inputCount: presses } : {})
  })
}

export function normalize(
  source: Parameters<typeof _internals.normalizeHookPayload>[0],
  payload: Record<string, unknown>
) {
  return _internals.normalizeHookPayload(source, buildBody(payload), 'production')
}

export function jsonl(...records: unknown[]): string {
  return records.map((record) => `${JSON.stringify(record)}\n`).join('')
}
