import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readTimingBaseline } from './ci-shard-assignment.mjs'
import { UNIT_PLAN_VERSION, unitPlanDigest, unitShardMatrix } from './ci-unit-plan-evidence.mjs'
import TimingSequencer from './ci-unit-sequencer.mjs'

const files = ['src/a.test.ts', 'src/b.test.ts', 'src/c.test.ts', 'src/d.test.ts']
let root
let planPath
let assignmentPath
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'unit-sequencer-'))
  planPath = join(root, 'selection.json')
  assignmentPath = join(root, 'assignment.json')
  vi.stubEnv('QUIRKY_UNIT_SELECTION_PLAN', planPath)
  vi.stubEnv('QUIRKY_SHARD_MANIFEST', assignmentPath)
  vi.stubEnv('QUIRKY_SHARD_SOURCE_SHA', 'current')
  vi.stubEnv('GITHUB_RUN_ID', '41')
  vi.stubEnv('GITHUB_RUN_ATTEMPT', '2')
  vi.stubEnv('QUIRKY_UNIT_EXPECTED_MODE', 'selected')
  vi.stubEnv('QUIRKY_UNIT_SELECTION_BASE_SHA', 'base')
  vi.stubEnv('QUIRKY_UNIT_SELECTION_PLAN_SHA256', undefined)
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

function publish(overrides = {}, corrupt = false) {
  const bytes = JSON.stringify({
    version: UNIT_PLAN_VERSION,
    sourceSha: 'current',
    baseSha: 'base',
    runId: '41',
    runAttempt: '1',
    mode: 'selected',
    selectionAvailable: true,
    baselineSha256: readTimingBaseline('unit').baselineSha256,
    files,
    workflowPaths: [],
    workflowContracts: [],
    candidateFiles: files.slice(0, 2),
    executionFiles: files.slice(0, 2),
    shards: unitShardMatrix(2),
    ...overrides
  })
  vi.stubEnv('QUIRKY_UNIT_SELECTION_PLAN_SHA256', unitPlanDigest(bytes))
  writeFileSync(planPath, corrupt ? `${bytes} ` : bytes)
}

async function shard(index, count = 2, discovered = files) {
  const sequencer = new TimingSequencer({ config: { root, shard: { index, count } } })
  const specs = discovered.map((file) => ({ moduleId: join(root, file) }))
  return (await sequencer.shard(specs)).map((spec) => spec.moduleId)
}

it('uses the same run’s pinned plan exactly once across shards on a job retry', async () => {
  publish()
  const first = await shard(1)
  const second = await shard(2, 2, files.toReversed())
  expect([...first, ...second].sort()).toEqual(files.slice(0, 2).map((file) => join(root, file)))
  expect(JSON.parse(readFileSync(assignmentPath, 'utf8'))).toMatchObject({
    runAttempt: '2',
    selectedShard: 2,
    selectionMode: 'selected',
    planSha256: unitPlanDigest(readFileSync(planPath))
  })
})

it('pins the timing snapshot for all workers, including failed-job retries', async () => {
  const path = join(root, 'unit-weights.json')
  const bytes = JSON.stringify({ timings: { [files[1]]: 9000, [files[0]]: 1 }, overheadMs: 0 })
  writeFileSync(path, bytes)
  publish({ baselineSha256: unitPlanDigest(bytes) })
  expect(await shard(1)).toEqual([join(root, files[1])])
  writeFileSync(path, JSON.stringify({ timings: { [files[0]]: 9000 } }))
  await expect(shard(2)).rejects.toThrow('provenance')
  rmSync(path)
  await expect(shard(2)).rejects.toThrow('provenance')
})

it('runs all discovered files in unplanned full mode even if a stale selected plan exists', async () => {
  publish()
  vi.stubEnv('QUIRKY_UNIT_EXPECTED_MODE', 'full')
  vi.stubEnv('QUIRKY_UNIT_SELECTION_PLAN_SHA256', '')
  vi.stubEnv('QUIRKY_UNIT_SELECTION_BASE_SHA', '')
  expect([...(await shard(1)), ...(await shard(2))].sort()).toEqual(
    files.map((file) => join(root, file))
  )
})

it('fails the shard if its required plan was not downloaded', async () => {
  await expect(shard(1)).rejects.toThrow('required')
  vi.stubEnv('QUIRKY_UNIT_SELECTION_PLAN_SHA256', 'abc')
  await expect(shard(1)).rejects.toThrow(/ENOENT|no such file/i)
})

it('rejects damaged or substituted plan bytes', async () => {
  publish({}, true)
  await expect(shard(1)).rejects.toThrow('artifact differs')
})

it.each([
  [{ sourceSha: 'stale' }, 'provenance'],
  [{ baseSha: 'stale' }, 'provenance'],
  [{ runId: 'old' }, 'provenance'],
  [{ runAttempt: '3' }, 'provenance'],
  [{ mode: 'shadow' }, 'provenance'],
  [{ baselineSha256: 'stale' }, 'provenance'],
  [{ shards: unitShardMatrix(5) }, 'matrix'],
  [
    {
      shards: [
        { index: 1, count: 2 },
        { index: 1, count: 2 }
      ]
    },
    'matrix'
  ],
  [{ files: files.slice(1) }, 'discovery'],
  [{ workflowPaths: ['.github/workflows/new.yml'] }, 'Missing required workflow contracts'],
  [{ executionFiles: [files[0]] }, 'required files'],
  [{ executionFiles: [files[0], 'src/outside.test.ts'] }, 'required files'],
  [{ candidateFiles: [files[0], files[0]], executionFiles: [files[0], files[0]] }, 'required files']
])('fails instead of mixing full and selected sharding for %j', async (override, error) => {
  publish(override)
  await expect(shard(1)).rejects.toThrow(error)
})

it('does not accept actual worker discovery or a CLI shard count that differs from the plan', async () => {
  publish()
  await expect(shard(1, 2, files.slice(1))).rejects.toThrow('discovery')
  await expect(shard(1, 1)).rejects.toThrow('matrix')
})
