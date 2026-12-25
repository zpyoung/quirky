import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeAll, expect, it } from 'vitest'
import { FAULTS, withFault } from './injected-faults.mjs'
import { openSqliteEngine } from './sqlite-engine.mjs'
import { openWorkloadSet } from './workload-corpora.mjs'
import { comparisonFailures } from './workload-decision.mjs'
import { runWorkloads } from './workload-measurement.mjs'
import { UnsupportedQueryError } from './workload-problems.mjs'

const folders = []
let set

beforeAll(async () => {
  set = await openWorkloadSet('observed', {
    part: 'tuning',
    limits: { defaultLimitBytes: 0 },
    readEvery: 2,
    sampling: { liveDeliveries: 5, sessions: 4, attemptPairs: 4, expiredShare: 0.1 }
  })
})
afterEach(() => {
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true })
  }
})

async function failuresOf(breakEngine, unsupported) {
  const folder = mkdtempSync(join(tmpdir(), 'trace-workloads-'))
  folders.push(folder)
  const { problems } = await runWorkloads({
    open: async () => breakEngine(await openSqliteEngine({ folder, engineMemoryMiB: 16 })),
    set,
    unsupported,
    schedule: { warmupPasses: 0, measuredPasses: 1 },
    instruments: {
      cpuSeconds: () => 0,
      diskBytes: () => 0,
      takeMemory: () => ({ storeMiB: 0, trialMiB: 0 })
    }
  })
  return comparisonFailures({ trials: [{ arm: 'sqlite', set: 'observed', round: 0, problems }] })
}

it('finds nothing wrong with SQLite', async () => {
  expect(await failuresOf((engine) => engine)).toEqual([])
})

it.each(Object.entries(FAULTS))(
  'fails the comparison on an injected %s',
  async (fault, { reports, at }) => {
    const failures = await failuresOf((engine) => withFault(engine, fault))
    expect(failures).toEqual(
      expect.arrayContaining([expect.stringMatching(new RegExp(`^${reports}: `))])
    )
    if (at) {
      expect(failures).toEqual([expect.stringContaining(` first ${at} `)])
    }
  }
)

it('accepts an unsupported question only where the store said so before', async () => {
  const withoutSums = (engine) => ({
    ...engine,
    async query(sql) {
      if (sql.includes('without_cost')) {
        throw new UnsupportedQueryError('no sums')
      }
      return engine.query(sql)
    }
  })
  expect(await failuresOf(withoutSums, { costs: 'It has no sums.' })).toEqual([])
  expect(await failuresOf(withoutSums, { attempts: 'It has no diff.' })).not.toEqual([])
})
