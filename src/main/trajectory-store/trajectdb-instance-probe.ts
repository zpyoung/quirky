import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { TrajectoryEnvelope, TrajectoryEvent } from '../../packages/plugin-sdk/trajectory'
import release from '../../shared/trajectdb-release.json'
import type { TrajectoryStoreCapability } from '../../shared/trajectory-store-status'
import { TrajectoryStoreError, type TrajectdbClient } from './trajectdb-client'
import { openTrajectdbStore } from './trajectdb-trajectory-store'
import { matchQuery } from './trajectory-event-rows'

const PROBE_TIMEOUT_MS = 3_000
const CANARY_SCOPE = { project: 'quirky-capability-probe', host: 'probe', run: null }

type TrajectdbInstance = 'absent' | 'starting' | { version: string }

/** Finds out what listens on the port before any key is sent to it. */
export async function identifyInstance(client: TrajectdbClient): Promise<TrajectdbInstance> {
  const ask = async (path: string) => {
    try {
      return await client.request(path, { timeoutMs: PROBE_TIMEOUT_MS, authenticated: false })
    } catch (error) {
      if (error instanceof TrajectoryStoreError && error.reason === 'request_failed') {
        throw new TrajectoryStoreError('port_conflict', 'Something else uses the TrajectDB port.')
      }
      throw error
    }
  }
  let ready
  try {
    ready = await ask('/readyz')
  } catch (error) {
    if (error instanceof TrajectoryStoreError && error.reason === 'not_running') {
      return 'absent'
    }
    throw error
  }
  if (!/"engine"\s*:\s*"trajectdb"/.test(ready.body)) {
    throw new TrajectoryStoreError('port_conflict', 'Something else uses the TrajectDB port.')
  }
  if (ready.status !== 200) {
    return 'starting'
  }
  // `SELECT version()` answers with a ClickHouse number that never changes.
  const metrics = await ask('/metrics')
  const version = /^trajectdb_build_info\{[^}\n]*version="([^"\n]{1,64})"/m.exec(metrics.body)?.[1]
  return { version: version ?? 'unknown' }
}

export function requireSupportedVersion(version: string | null): void {
  if (version !== release.version) {
    throw new TrajectoryStoreError(
      'version_unsupported',
      `Quirky is tested with TrajectDB ${release.version} only.`
    )
  }
}

/** Without a key file the server makes every local caller an administrator. */
export async function requireAuthentication(client: TrajectdbClient): Promise<void> {
  const reply = await client.request('/api/v1/query', {
    timeoutMs: PROBE_TIMEOUT_MS,
    body: { query: 'SELECT 1' },
    authenticated: false
  })
  if (reply.status !== 401) {
    throw new TrajectoryStoreError('authentication_off', 'TrajectDB answers without a key.')
  }
  await client.query('SELECT 1', PROBE_TIMEOUT_MS)
}

function canaryTrace(): TrajectoryEvent[] {
  const id = randomUUID()
  const base = {
    version: 1,
    revision: 1,
    observedAt: { unknown: 'synthetic' },
    scope: {
      project: CANARY_SCOPE.project,
      host: CANARY_SCOPE.host,
      objectiveRevision: null,
      session: id,
      run: id,
      attempt: id,
      branch: null,
      turn: null
    },
    provenance: { producer: 'quirky.probe', producerVersion: '1', basis: 'observed' },
    snapshot: null,
    coverage: { status: 'complete', missing: [] }
  } satisfies Omit<TrajectoryEnvelope, 'id' | 'source' | 'actor' | 'span' | 'parentSpan'>
  return [
    {
      ...base,
      id: `${id}:launch`,
      source: { id: 'probe', epoch: id, sequence: 1 },
      actor: { kind: 'host', id: null },
      span: 'launch',
      parentSpan: null,
      type: 'launch',
      agent: 'probe',
      model: { unknown: 'synthetic' },
      origin: { kind: 'new' }
    },
    {
      ...base,
      id: `${id}:tool`,
      source: { id: 'probe', epoch: id, sequence: 2 },
      actor: { kind: 'agent', id: null },
      span: 'tool',
      parentSpan: 'launch',
      type: 'tool',
      call: 'probe',
      name: 'probe',
      phase: 'ended',
      outcome: 'failure',
      durationMs: 1
    }
  ]
}

/** Sends a synthetic trace through this instance and reports only what was seen to work. */
export async function proveCapabilities(
  client: TrajectdbClient
): Promise<TrajectoryStoreCapability[]> {
  const proven: TrajectoryStoreCapability[] = []
  const store = await openTrajectdbStore(client, { maxEvents: Number.MAX_SAFE_INTEGER })
  const trace = canaryTrace()
  const prove = async (capability: TrajectoryStoreCapability, works: () => Promise<boolean>) => {
    try {
      if (await works()) {
        proven.push(capability)
      }
    } catch (error) {
      // A server that is gone or refuses the key is not a missing capability.
      if (!(error instanceof TrajectoryStoreError) || error.reason !== 'request_failed') {
        throw error
      }
    }
  }
  const matches = async (pattern: string) =>
    (await client.query(matchQuery(CANARY_SCOPE, pattern), PROBE_TIMEOUT_MS)).length
  const { project, host } = CANARY_SCOPE
  const run = trace[0].scope.run
  const readBack = async (of = run) => {
    const page = await store.history.read({ project, host, run: of })
    return page.status === 'page' ? page.events : null
  }
  await prove('otlp-ingest', async () =>
    (await store.accept(trace)).every((receipt) => receipt.status === 'accepted')
  )
  await prove('scoped-read', async () => {
    const other = await readBack(randomUUID())
    return isDeepStrictEqual(await readBack(), trace) && other?.length === 0
  })
  await prove(
    'trajectory-predicate',
    async () =>
      (await matches('AGENT -> TOOL(ERROR)')) > 0 && (await matches('TOOL -> AGENT')) === 0
  )
  // The whole scope, so a probe that was cut short leaves nothing behind for long.
  await prove('scoped-purge', async () => {
    const { purged } = await store.purge(CANARY_SCOPE)
    return purged >= trace.length && (await readBack())?.length === 0
  })
  return proven
}
