import { describe, expect, it } from 'vitest'
import { buildUnitDependencyGraph } from './ci-unit-dependency-graph.mjs'
import { UNIT_SETUP_FILES } from './ci-unit-files.mjs'
import { fingerprintUnitResults } from './ci-unit-result-fingerprints.mjs'
import { findPreviousResults, reviewUnitReuse } from './ci-unit-result-reuse.mjs'

const LOCKFILE = 'pnpm-lock.yaml'
const runtime = { image: 'ubuntu24-1', platform: 'linux', arch: 'arm64', node: '24.23.0' }
const project = {
  ...Object.fromEntries(
    ['config/vitest.config.ts', 'config/scripts/run-vitest.mjs', ...UNIT_SETUP_FILES].map(
      (file) => [file, 'export {}']
    )
  ),
  [LOCKFILE]: 'react@19',
  'package.json': '{}',
  'src/shared/deep.ts': 'export const deep = 1',
  'src/shared/middle.ts': "export { deep } from './deep'",
  'src/shared/loop.ts': "import './middle'; export const loop = 1",
  'src/shared/types.ts': 'export type Shape = { a: 1 }',
  'src/shared/style.css': 'a {}',
  'src/shared/disk.ts': "import { readFileSync } from 'node:fs'; export const read = readFileSync",
  'src/shared/dynamic.ts': 'export const load = (name) => import(name)',
  'src/shared/deep.test.ts': "import './loop'",
  'src/shared/typed.test.ts': "import type { Shape } from './types'",
  'src/shared/alone.test.ts': 'export const alone = 1',
  'src/shared/reads.test.ts': "import './disk'",
  'src/shared/opaque.test.ts': "import './dynamic'",
  'src/shared/missing.test.ts': "import './not-there'",
  'src/shared/clock.test.ts': 'export const now = performance.now()',
  'src/shared/queue.integration.test.ts': 'export const queue = 1'
}
const isTest = (file) => file.endsWith('.test.ts')

function fingerprints(changes = {}, options = {}) {
  const sources = Object.fromEntries(
    Object.entries({ ...project, ...changes }).filter(([, source]) => source !== null)
  )
  const code = new Map(
    Object.entries(sources).filter(([file]) => /^(?:src|config)\/.*\.(?:ts|mjs|json)$/.test(file))
  )
  const graph = { ...buildUnitDependencyGraph(code), files: new Set(code.keys()) }
  return fingerprintUnitResults({
    files: Object.keys(sources).filter(isTest).sort(),
    graph,
    blobs: new Map(Object.entries(sources).map(([file, source]) => [file, `blob ${source}`])),
    readSource: (file) => sources[file],
    runtime,
    ...options
  })
}

const original = fingerprints()
const changedBy = (changes, options) => {
  const after = fingerprints(changes, options)
  return Object.keys(original).filter(
    (file) => after[file]?.fingerprint !== original[file].fingerprint
  )
}
const ALL = Object.keys(original)

describe('unit input fingerprints', () => {
  it('is stable for unchanged inputs', () => {
    expect(changedBy({})).toEqual([])
  })

  it.each([
    ['a transitive import', { 'src/shared/deep.ts': 'export const deep = 2' }, ['deep']],
    ['a type-only import', { 'src/shared/types.ts': 'export type Shape = { a: 2 }' }, ['typed']],
    ['the test itself', { 'src/shared/alone.test.ts': 'export const alone = 2' }, ['alone']],
    [
      'an added module that shadows an existing resolution',
      { 'src/shared/deep/index.ts': 'export const deep = 3' },
      ['deep']
    ],
    ['a deleted dependency', { 'src/shared/deep.ts': null }, ['deep']],
    [
      'a new edge between unchanged modules',
      { 'src/shared/alone.test.ts': "import './types'; export const alone = 1" },
      ['alone']
    ]
  ])('changes only the tests reached by %s', (_, changes, names) => {
    expect(changedBy(changes)).toEqual(names.map((name) => `src/shared/${name}.test.ts`))
  })

  it.each([
    ['the lockfile', { [LOCKFILE]: 'react@20' }],
    ['the manifest', { 'package.json': '{"type":"module"}' }],
    ['a TypeScript configuration', { 'config/tsconfig.node.json': '{}' }],
    ['the Vitest configuration', { 'config/vitest.config.ts': 'export default {}' }],
    ['a setup file', { [UNIT_SETUP_FILES[0]]: 'export const setup = 1' }],
    ['a dependency patch', { 'config/patches/x.patch': 'diff' }],
    ['the unit workflow', { '.github/workflows/unit-tests.yml': 'jobs: {}' }],
    ['an asset no import graph tracks', { 'src/shared/style.css': 'b {}' }]
  ])('invalidates every test when %s changes', (_, changes) => {
    expect(changedBy(changes)).toEqual(ALL)
  })

  it.each([{ arch: 'x64' }, { node: '24.24.0' }, { image: 'ubuntu24-2' }, { platform: 'darwin' }])(
    'invalidates every test on another runtime: %o',
    (change) => {
      expect(changedBy({}, { runtime: { ...runtime, ...change } })).toEqual(ALL)
    }
  )

  it('withholds every test whose inputs or stability it cannot prove', () => {
    const reasons = Object.fromEntries(
      Object.entries(original).map(([file, entry]) => [
        file.replace('src/shared/', '').replace('.test.ts', ''),
        entry.ineligible ?? null
      ])
    )
    expect(reasons).toMatchObject({
      deep: null,
      typed: null,
      alone: null,
      reads: 'filesystem, process or native access',
      opaque: 'opaque dependency',
      missing: 'unresolved dependency',
      clock: 'clock, chance or host access in the test',
      'queue.integration': 'integration or timing suite'
    })
  })

  it('covers every file below a directory the test names, and no sibling', () => {
    const sources = {
      'src/shared/scan.test.ts': "export const root = join('src', 'fixtures')",
      'src/fixtures/one.ts': 'export const one = 1',
      'src/fixtures-old/two.ts': 'export const two = 1'
    }
    const print = (changes) =>
      fingerprints({ ...sources, ...changes })['src/shared/scan.test.ts'].fingerprint
    const before = print({})
    expect(print({ 'src/fixtures/one.ts': 'export const one = 2' })).not.toBe(before)
    expect(print({ 'src/fixtures/added.ts': 'export const added = 1' })).not.toBe(before)
    expect(print({ 'src/fixtures-old/two.ts': 'export const two = 2' })).toBe(before)
  })

  it('refuses to fingerprint a test missing from the graph or from Git', () => {
    expect(() => fingerprints({}, { files: ['src/shared/ghost.test.ts'] })).toThrow('missing')
  })
})

const A = 'src/a.test.ts'
const B = 'src/b.test.ts'
const plan = (runId, files, fields = {}) => ({
  version: 1,
  runId,
  sourceSha: `source-${runId}`,
  files: Object.fromEntries(
    Object.entries(files).map(([file, value]) => [
      file,
      typeof value === 'string' ? { fingerprint: value } : value
    ])
  ),
  ...fields
})
const shard = (runId, results, fields = {}) => {
  const source = { sourceSha: `source-${runId}`, runId: String(runId) }
  return {
    assignment: source,
    timing: {
      ...source,
      metric: 'module-duration-v1',
      unhandledErrors: 0,
      status: Object.values(results).includes('failed') ? 'failed' : 'passed',
      platform: 'linux',
      arch: 'arm64',
      nodeVersion: '24.23.0',
      bunVersion: '1.4.3',
      vitestVersion: '4.1.0',
      results,
      timings: Object.fromEntries(Object.keys(results).map((file) => [file, 1000])),
      ...fields
    }
  }
}
const review = (fingerprintPlan, reports, previous = null) =>
  reviewUnitReuse({ fingerprints: fingerprintPlan, reports, previous })

describe('shadow reuse review', () => {
  const first = review(plan(1, { [A]: 'f1', [B]: 'f1' }), [
    shard(1, { [A]: 'passed', [B]: 'passed' })
  ])

  it('starts with nothing reusable, then matches unchanged passes only', () => {
    expect(first.review).toMatchObject({ files: 2, reusable: 0, missedFailures: [] })
    const second = review(
      plan(2, { [A]: 'f1', [B]: 'f2' }),
      [shard(2, { [A]: 'passed', [B]: 'passed' })],
      first.record
    )
    expect(second.review).toMatchObject({ reusable: 1, reusableWorkerMs: 1000 })
    expect(second.review.notReusable).toEqual({ 'inputs changed': { files: 1, workerMs: 1000 } })
  })

  it('reports a failure that reuse would have hidden, and bars that file afterwards', () => {
    const failed = review(plan(2, { [A]: 'f1' }), [shard(2, { [A]: 'failed' })], first.record)
    expect(failed.review.missedFailures).toEqual([
      { file: A, passedIn: 1, passedSource: 'source-1' }
    ])
    const later = review(plan(3, { [A]: 'f1' }), [shard(3, { [A]: 'passed' })], failed.record)
    expect(later.review.reusable).toBe(0)
    expect(later.review.notReusable).toHaveProperty('failed earlier with unchanged inputs')
  })

  it('never records a failed, skipped or ineligible result as a pass', () => {
    const { record } = review(
      plan(1, { [A]: 'f1', [B]: { fingerprint: 'f1', ineligible: 'opaque dependency' } }),
      [shard(1, { [A]: 'failed', [B]: 'passed' })]
    )
    expect(record.passes).toEqual({})
  })

  it.each([
    ['another source', { sourceSha: 'other' }],
    ['another run', { runId: '9' }],
    ['unhandled errors', { unhandledErrors: 1 }],
    ['an interrupted run', { status: 'interrupted' }]
  ])('ignores a shard with %s', (_, fields) => {
    const ignored = review(plan(1, { [A]: 'f1' }), [shard(1, { [A]: 'passed' }, fields)])
    expect(ignored.review).toMatchObject({ files: 0, shards: 0, ignoredShards: 1 })
    expect(ignored.record.passes).toEqual({})
  })

  it('does not carry a pass to another architecture or toolchain', () => {
    for (const fields of [{ arch: 'x64' }, { nodeVersion: '25.0.0' }, { vitestVersion: '5.0.0' }]) {
      const other = review(
        plan(2, { [A]: 'f1' }),
        [shard(2, { [A]: 'passed' }, fields)],
        first.record
      )
      expect(other.review.reusable, JSON.stringify(fields)).toBe(0)
    }
  })

  it('drops removed suites and distrusts records in another format', () => {
    const removed = review(plan(2, { [A]: 'f1' }), [shard(2, { [A]: 'passed' })], first.record)
    expect(Object.keys(removed.record.passes)).toEqual([A])
    for (const previous of [
      { ...first.record, version: 2 },
      { ...first.record, fingerprintVersion: 2 },
      { ...first.record, passes: null },
      { ...first.record, barred: undefined },
      'corrupt'
    ]) {
      const again = review(plan(2, { [A]: 'f1' }), [shard(2, { [A]: 'passed' })], previous)
      expect(again.review.reusable).toBe(0)
    }
  })
})

it('reads earlier results only from this repository’s own PR Checks', async () => {
  const env = { GITHUB_REPOSITORY_ID: '5' }
  const name = 'unit-results-pr-7'
  const artifact = (id, created_at, fields = {}) => ({
    id,
    name,
    created_at,
    expired: false,
    digest: `sha256:${'a'.repeat(64)}`,
    workflow_run: { id: id * 10, repository_id: 5, head_repository_id: 5 },
    ...fields
  })
  const run = { event: 'pull_request', path: '.github/workflows/pr.yml@refs/pull/7/merge' }
  const find = (artifacts, details = run) =>
    findPreviousResults(name, env, async (path) =>
      path.startsWith('actions/artifacts') ? { artifacts } : details
    )
  const old = artifact(1, '2026-12-22T01:00:00Z')
  const recent = artifact(2, '2026-12-22T02:00:00Z')
  expect(await find([old, recent])).toEqual({ artifactId: 2, runId: 20 })
  const fork = { id: 20, repository_id: 5, head_repository_id: 6 }
  for (const fields of [{ expired: true }, { digest: null }, { workflow_run: fork }]) {
    expect(await find([{ ...recent, ...fields }])).toBeNull()
  }
  expect(await find([recent], { ...run, event: 'workflow_dispatch' })).toBeNull()
  expect(await find([recent], { ...run, path: '.github/workflows/other.yml' })).toBeNull()
})
