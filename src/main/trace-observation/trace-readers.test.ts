// TraceReaders.snapshot revalidation: a grant closed, revoked or rotated while the async
// read is paused must take the snapshot back, even when the old collection still exists
// closed beside an active replacement. No rows are returned in those cases.

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TRAJECTORY_CAPABILITIES } from '../../packages/plugin-sdk/trajectory'
import { TRACE_LIMITS } from '../../shared/trace-observation'
import type * as collectedModule from './collected-trace-events'
import { TraceObservationError } from './trace-observation-error'
import { ALPHA, ALPHA_WORKSPACE, TRACE_CATALOG, toolEvent } from './trace-observation-test-fixture'
import { TraceObservationService, type TraceSessionCaller } from './trace-observation-service'

const gateState = vi.hoisted(() => ({
  current: null as Promise<unknown> | null,
  entered: false
}))

vi.mock('./collected-trace-events', async (importOriginal) => {
  const actual = await importOriginal<typeof collectedModule>()
  return {
    ...actual,
    collectedTraceEvents: async (
      ...args: Parameters<typeof collectedModule.collectedTraceEvents>
    ) => {
      if (gateState.current) {
        gateState.entered = true
        await gateState.current
      }
      return actual.collectedTraceEvents(...args)
    }
  }
})

let root: string
let now: number
let service: TraceObservationService

function session(sessionId = 'session-a'): TraceSessionCaller {
  return {
    record: {
      sessionId,
      provider: 'pi',
      location: {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId: ALPHA_WORKSPACE,
        workspaceKind: 'git-worktree'
      }
    },
    holdsProof: true
  }
}

const enable = (maxAgeDays: number = TRACE_LIMITS.maxAgeDays.default) =>
  service.enable({
    project: ALPHA,
    agent: 'pi',
    workspaces: null,
    branches: null,
    holdouts: [],
    exportTo: [],
    limits: { maxAgeDays, maxBytes: TRACE_LIMITS.maxBytes.default }
  })

/** Enables the grant and ingests three tool calls as this session. */
async function collectThreeEvents(): Promise<void> {
  await enable()
  const caller = session()
  const { collection, scope } = await service.openCollection(caller, TRAJECTORY_CAPABILITIES)
  const batch = ['call-1', 'call-2', 'call-3'].map((id) => toolEvent(id, scope, now))
  await service.ingest(caller, collection, batch)
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'quirky-trace-readers-'))
  now = Date.parse('2026-12-24T12:00:00.000Z')
  gateState.current = null
  gateState.entered = false
  service = new TraceObservationService({
    directory: join(root, 'trace-observation'),
    hostId: async () => 'host-raw-id',
    consentHost: async () => 'host-raw-id',
    catalog: async () => TRACE_CATALOG,
    now: () => now
  })
  await service.start()
  await service.settled()
})

afterEach(() => {
  service.stop()
  rmSync(root, { recursive: true, force: true })
})

/** Holds the next collected read open until release is called. */
function armGate(): { release: () => void } {
  const { promise: held, resolve } = Promise.withResolvers<void>()
  gateState.current = held
  return { release: () => resolve() }
}

async function pausedSnapshot(): Promise<{ reading: Promise<unknown>; release: () => void }> {
  const { release } = armGate()
  const reading = service.readers.snapshot(session().record, true)
  await vi.waitFor(() => expect(gateState.entered).toBe(true))
  return { reading, release }
}

const refusalOf = async (run: Promise<unknown>): Promise<string> =>
  run.then(
    () => 'resolved',
    (error: unknown) => (error instanceof TraceObservationError ? error.refusal : 'other')
  )

describe('TraceReaders.snapshot revalidation', () => {
  it('returns the rows when the grant stays active through the read', async () => {
    await collectThreeEvents()
    const snapshot = await service.readers.snapshot(session().record, true)
    expect(snapshot.events).toHaveLength(3)
    expect(snapshot.sessionHandle).not.toBe('')
    expect(snapshot.project).toBe(snapshot.events[0]?.scope.project)
  })

  it('returns nothing when collection is disabled during a paused read', async () => {
    await collectThreeEvents()
    const { reading, release } = await pausedSnapshot()
    try {
      await service.stopCollecting(ALPHA, 'pi')
    } finally {
      release()
    }
    expect(await refusalOf(reading)).toBe('collection_closed')
  })

  it('returns nothing when a replacement collection opens during a paused read', async () => {
    await collectThreeEvents()
    const { reading, release } = await pausedSnapshot()
    try {
      // Retention-only changes keep the same collection (enable compares scope
      // settings minus limits), so replace for real: stop, then re-enable.
      await service.stopCollecting(ALPHA, 'pi')
      await enable()
      const status = await service.status(ALPHA)
      const collections = status.scopes[0]?.collections ?? []
      const closed = collections.find((entry) => entry.closedAt !== null)
      const open = collections.find((entry) => entry.closedAt === null)
      expect(closed).toBeDefined()
      expect(open).toBeDefined()
      expect(open?.id).not.toBe(closed?.id)
      expect(status.scopes[0]?.state).toBe('observing')
    } finally {
      release()
    }
    // The paused read was admitted under the old collection: refused despite re-enable.
    expect(await refusalOf(reading)).toBe('collection_closed')
    // The replacement grant itself is active for new reads.
    await expect(service.readers.snapshot(session().record, true)).resolves.toBeDefined()
  })
})
