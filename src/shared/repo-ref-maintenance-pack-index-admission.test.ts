import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PACK_INDEX_MAINTENANCE_FAILURE_COOLDOWN_MS } from './repo-pack-index-maintenance-policy'
import { RepoRefMaintenance } from './repo-ref-maintenance'

describe('RepoRefMaintenance pack-index admission', () => {
  let tempDir: string | null = null

  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true })
      tempDir = null
    }
  })

  it('runs pack-index maintenance while agents are working, and defers pack-refs until idle', async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'quirky-ref-maint-'))
    writeFileSync(join(tempDir, 'ref-a'), '0000000000000000000000000000000000000000\n')
    let agentsWorking = true
    let packIndexBusy = false
    let packIndexCalls = 0
    let packRefsCalls = 0
    const outcomes: unknown[] = []

    const maintenance = new RepoRefMaintenance({
      now: () => Date.now(),
      isBusy: () => packIndexBusy || agentsWorking,
      isPackIndexBusy: () => packIndexBusy,
      quietPeriodMs: 1_000,
      looseRefThreshold: 1,
      observe: (attempt) =>
        attempt({
          setAttribute: (key, value) => {
            if (key === 'repo.maintenance_outcome') {
              outcomes.push(value)
            }
          }
        })
    })

    const refsDir = tempDir
    maintenance.arm({
      key: 'local::/repo/.git',
      resolveRefsDirectory: async () => refsDir,
      maintainPackIndex: async () => {
        packIndexCalls += 1
        return 'written'
      },
      packRefs: async () => {
        packRefsCalls += 1
      }
    })

    packIndexBusy = true
    await vi.advanceTimersByTimeAsync(1_000)
    await maintenance.whenAttemptSettled()
    expect(packIndexCalls).toBe(0)
    expect(packRefsCalls).toBe(0)

    packIndexBusy = false
    await vi.advanceTimersByTimeAsync(2_000)
    await maintenance.whenAttemptSettled()
    expect(packIndexCalls).toBe(1)
    expect(packRefsCalls).toBe(0)
    expect(outcomes).toContain('index_only')

    agentsWorking = false
    await vi.advanceTimersByTimeAsync(4_000)
    await maintenance.whenAttemptSettled()
    expect(packRefsCalls).toBe(1)

    maintenance.dispose()
  })

  it('still runs pack-refs when the pack-index probe times out, and retries MIDX after the failure cooldown', async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'quirky-ref-maint-'))
    writeFileSync(join(tempDir, 'ref-a'), '0000000000000000000000000000000000000000\n')
    let packIndexCalls = 0
    let packRefsCalls = 0

    const maintenance = new RepoRefMaintenance({
      now: () => Date.now(),
      isBusy: () => false,
      quietPeriodMs: 1_000,
      looseRefThreshold: 1
    })

    const refsDir = tempDir
    const target = {
      key: 'local::/repo/.git',
      resolveRefsDirectory: async () => refsDir,
      maintainPackIndex: async () => {
        packIndexCalls += 1
        return packIndexCalls === 1 ? ('probe_timed_out' as const) : ('written' as const)
      },
      packRefs: async () => {
        packRefsCalls += 1
      }
    }

    maintenance.arm(target)
    await vi.advanceTimersByTimeAsync(1_000)
    await maintenance.whenAttemptSettled()

    expect(packIndexCalls).toBe(1)
    expect(packRefsCalls).toBe(1)

    await vi.advanceTimersByTimeAsync(PACK_INDEX_MAINTENANCE_FAILURE_COOLDOWN_MS)
    maintenance.arm(target)
    await vi.advanceTimersByTimeAsync(1_000)
    await maintenance.whenAttemptSettled()
    expect(packIndexCalls).toBe(2)

    maintenance.dispose()
  })
})
