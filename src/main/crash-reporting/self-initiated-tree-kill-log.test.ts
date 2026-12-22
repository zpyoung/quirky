import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: {
    getVersion: () => '1.4.194-test',
    getAppMetrics: () => []
  }
}))

import { clearCrashBreadcrumbsForTest, getCrashBreadcrumbSnapshot } from './crash-breadcrumb-store'
import { ProcessGoneDedupe } from './process-gone-dedupe'
import { recordProcessGoneCrash, type ProcessGoneCrashEvent } from './process-gone-recorder'
import { resetProcessGoneSiblingCorrelationForTest } from './process-gone-sibling-correlation'
import {
  findSelfInitiatedTreeKills,
  recordSelfInitiatedTreeKill,
  resetSelfInitiatedTreeKillLogForTest,
  selfInitiatedTreeKillDetails
} from './self-initiated-tree-kill-log'
import {
  admitProcessTreeKill,
  setProcessTreeKillGate
} from '@quirky/process-host/process-tree-kill-gate'
import { installMainProcessTreeKillRecording } from '../process-tree-kill-recording'
import { _resetTracerForTests, setActiveSink } from '../observability/tracer'

/** The field shape: renderer, `reason=killed exitCode=1` (#G2). */
function killedRendererEvent(): ProcessGoneCrashEvent {
  return {
    source: 'renderer',
    processType: 'renderer',
    reason: 'killed',
    exitCode: 1,
    expectedTeardown: 'none',
    details: { processType: 'renderer' }
  }
}

type RecordedReport = { details: Record<string, unknown> }

function capturingStore(recorded: RecordedReport[]) {
  return {
    record: async (report: RecordedReport) => {
      recorded.push(report)
      return { id: 'report-1' }
    },
    attachDetails: async () => null
  }
}

/** Drives one crash through the recorder and returns the persisted details. */
async function recordKilledRenderer(): Promise<Record<string, unknown>> {
  const recorded: RecordedReport[] = []
  recordProcessGoneCrash(
    capturingStore(recorded) as never,
    killedRendererEvent(),
    new ProcessGoneDedupe(),
    async () => null
  )
  await vi.waitFor(() => expect(recorded).toHaveLength(1))
  return recorded[0]!.details
}

beforeEach(() => {
  setActiveSink({ push: () => {}, flush: () => {}, close: () => {} })
  clearCrashBreadcrumbsForTest()
  resetProcessGoneSiblingCorrelationForTest()
  resetSelfInitiatedTreeKillLogForTest()
})

afterEach(() => {
  vi.restoreAllMocks()
  _resetTracerForTests()
  clearCrashBreadcrumbsForTest()
  resetProcessGoneSiblingCorrelationForTest()
  resetSelfInitiatedTreeKillLogForTest()
})

describe('self-initiated tree kill breadcrumb', () => {
  it('separates an Quirky-issued tree kill from an external kill of the same shape', async () => {
    // Arm A — Quirky issues the kill through its own process-group choke point.
    recordSelfInitiatedTreeKill({
      pid: 4242,
      site: 'pty-descendant-sweep',
      scope: 'posix-process-group'
    })
    const selfKilled = await recordKilledRenderer()

    resetSelfInitiatedTreeKillLogForTest()
    clearCrashBreadcrumbsForTest()

    // Arm B — identical crash, nobody inside Quirky issued a kill.
    const externallyKilled = await recordKilledRenderer()

    expect(selfKilled.selfInitiatedKills).toMatch(
      /^posix-process-group\/pty-descendant-sweep\/pid4242 [+-]\d+ms$/
    )
    expect(selfKilled.selfInitiatedGroupKillCount).toBe(1)
    expect(externallyKilled.selfInitiatedKills).toBeUndefined()
    expect(externallyKilled.selfInitiatedGroupKillCount).toBeUndefined()
    // Every other recorded field is identical — that is why the breadcrumb exists.
    expect({
      ...selfKilled,
      selfInitiatedKills: null,
      selfInitiatedGroupKillCount: null
    }).toEqual({
      ...externallyKilled,
      selfInitiatedKills: null,
      selfInitiatedGroupKillCount: null
    })
  })

  it('records a durable breadcrumb so the kill survives into the diagnostic bundle', async () => {
    recordSelfInitiatedTreeKill({
      pid: 777,
      site: 'codex-app-server-teardown',
      scope: 'posix-process-group'
    })

    expect(getCrashBreadcrumbSnapshot()).toEqual([
      expect.objectContaining({
        name: 'self_tree_kill',
        data: expect.objectContaining({
          pid: 777,
          site: 'codex-app-server-teardown',
          scope: 'posix-process-group'
        })
      })
    ])
  })

  it('keeps only kills near the death and drops the rest of the ring', () => {
    const goneAt = 1_000_000
    recordSelfInitiatedTreeKill({
      pid: 1,
      site: 'a',
      scope: 'posix-process-group',
      at: goneAt - 6_000
    })
    recordSelfInitiatedTreeKill({
      pid: 2,
      site: 'b',
      scope: 'posix-process-group',
      at: goneAt - 90
    })
    recordSelfInitiatedTreeKill({
      pid: 3,
      site: 'c',
      scope: 'posix-process-group',
      at: goneAt + 500
    })

    const nearby = findSelfInitiatedTreeKills(goneAt)

    expect(nearby.map((kill) => kill.pid)).toEqual([2])
    expect(selfInitiatedTreeKillDetails(goneAt).selfInitiatedKills).toBe(
      'posix-process-group/b/pid2 -90ms'
    )
  })

  it('bounds the ring at 32 entries', () => {
    const goneAt = 2_000_000
    for (let index = 0; index < 40; index += 1) {
      recordSelfInitiatedTreeKill({
        pid: index + 1,
        site: 'sweep',
        scope: 'posix-process-group',
        at: goneAt - 10
      })
    }

    expect(findSelfInitiatedTreeKills(goneAt)).toHaveLength(32)
  })

  it('records a kill issued through the shared runProcess choke point', () => {
    installMainProcessTreeKillRecording()

    expect(
      admitProcessTreeKill({ pid: 3131, site: 'run-process-tree', scope: 'posix-process-group' })
    ).toBe(true)

    expect(findSelfInitiatedTreeKills(Date.now()).map((kill) => kill.pid)).toEqual([3131])
    setProcessTreeKillGate(null)
  })
})
