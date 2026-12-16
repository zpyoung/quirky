import { describe, expect, it, vi } from 'vitest'
import { buildUnitDependencyGraph } from './ci-unit-dependency-graph.mjs'
import { FULL_SHARD_COUNT, planUnitSelection, selectUnitFiles } from './ci-unit-selection.mjs'

const sources = new Map(
  Object.entries({
    'src/leaf.ts': 'export const value = 1',
    'src/forward.ts': `export * from './leaf'`,
    'src/consumer.test.ts': `import './forward'`,
    'src/dynamic.test.ts': `import('./leaf')`,
    'src/require.test.ts': `require('./leaf')`,
    'src/scan.test.ts': `import { readFileSync } from 'node:fs'; readFileSync('src/leaf.ts')`,
    'src/indirect.ts': `import('./' + file)`,
    'src/indirect.test.ts': `import './indirect'`,
    'src/unrelated.test.ts': 'export const test = 1',
    'src/renderer/src/view.tsx': 'export const value = 1',
    'src/view.test.ts': `import '@renderer/view'; import '@/view'`
  })
)
const graphOf = (sources) => ({
  ...buildUnitDependencyGraph(sources),
  files: new Set(sources.keys())
})
const graph = graphOf(sources)
const files = [...sources.keys()].filter((file) => file.endsWith('.test.ts')).sort()
const ready = { pull_request: { draft: false } }

describe('conservative unit selection', () => {
  it('follows re-exports, literal dynamic imports and requires, retaining indirect readers', () => {
    expect(selectUnitFiles(files, ['src/leaf.ts'], graph).files).toEqual([
      'src/consumer.test.ts',
      'src/dynamic.test.ts',
      'src/indirect.test.ts',
      'src/require.test.ts',
      'src/scan.test.ts'
    ])
  })

  it('keeps changed standalone specs and indirect readers without their unrelated static neighbors', () => {
    expect(selectUnitFiles(files, ['src/unrelated.test.ts'], graph).files).toEqual([
      'src/indirect.test.ts',
      'src/scan.test.ts',
      'src/unrelated.test.ts'
    ])
    expect(selectUnitFiles(files, ['src/renderer/src/view.tsx'], graph).files).toContain(
      'src/view.test.ts'
    )
  })

  it.each([
    ['shared spec', 'src/unrelated.test.ts', 'src/consumer.test.ts', "import './unrelated.test'"],
    [
      'shared raw spec',
      'src/unrelated.test.ts',
      'src/consumer.test.ts',
      "import './unrelated.test.ts?raw'"
    ],
    [
      'spec read as data',
      'src/unrelated.test.ts',
      'src/consumer.test.ts',
      "const path = 'src/unrelated.test.ts'"
    ],
    [
      'shared mocked spec',
      'src/unrelated.test.ts',
      'src/consumer.test.ts',
      "vi.mock('./unrelated.test')"
    ],
    [
      'globally installed input',
      'src/leaf.ts',
      'config/scripts/vitest-host-ports-setup.ts',
      "import '../../src/leaf'"
    ]
  ])('runs all tests for a %s', (_label, changed, consumer, source) => {
    const shared = new Map(sources).set(consumer, source)
    expect(selectUnitFiles(files, [changed], graphOf(shared))).toMatchObject({ full: true, files })
  })

  it('does not turn a listed test’s imports into global Vitest setup dependencies', () => {
    const inventory = new Map(sources)
      .set('config/vitest.config.ts', "import './runtime-tests'")
      .set('config/runtime-tests.ts', "export const tests = ['src/consumer.test.ts']")
    const indexed = graphOf(inventory)
    const selected = selectUnitFiles(files, ['src/leaf.ts'], indexed)
    expect(selected.files).toContain('src/consumer.test.ts')
    expect(selected.files).not.toContain('src/unrelated.test.ts')
    expect(selectUnitFiles(files, ['src/consumer.test.ts'], indexed).full).toBe(true)
    inventory.set('config/runtime-tests.ts', "import '../src/consumer.test.ts'")
    expect(selectUnitFiles(files, ['src/leaf.ts'], graphOf(inventory)).full).toBe(true)
  })

  it('does not mistake an opaque reader or partial discovery for proven coverage', () => {
    const uncovered = { ...graph, files: new Set([...graph.files, 'src/entry.ts']) }
    const partial = {
      ...graph,
      files: new Set([...graph.files].filter((file) => file !== 'src/view.test.ts'))
    }
    expect(selectUnitFiles(files, ['src/entry.ts'], uncovered)).toMatchObject({ full: true, files })
    expect(selectUnitFiles(files, ['src/leaf.ts'], partial)).toMatchObject({ full: true, files })
    expect(
      selectUnitFiles(files, ['src/leaf.ts'], () => {
        throw new Error('missing workspace package evidence')
      })
    ).toMatchObject({ full: true, files })
  })

  it.each(
    [
      [],
      ['pnpm-lock.yaml'],
      ['config/vitest.config.ts', 'src/leaf.ts'],
      ['src/main/providers/macos-local.ts'],
      ['src/shared/web-origin-security.ts'],
      ['src/packages/process-host/src/run-process.ts'],
      Array.from({ length: 21 }, (_, index) => `src/${index}.tsx`)
    ].map((changed) => ({ changed }))
  )('keeps full coverage without reading the graph for %j', ({ changed }) => {
    const loadGraph = vi.fn(() => graph)
    const plan = planUnitSelection({
      files,
      changed,
      graph: loadGraph,
      timings: {},
      mode: 'selected',
      event: ready
    })
    expect(plan.mode).toBe('full')
    expect(plan.executionFiles).toEqual(files)
    expect(loadGraph).not.toHaveBeenCalled()
  })

  it('selects ready but not draft or unknown PR events, while preserving explicit shadow and full runs', () => {
    const base = { files, changed: ['src/leaf.ts'], graph, timings: {} }
    for (const event of [{}, { pull_request: { draft: true } }]) {
      expect(planUnitSelection({ ...base, event, mode: 'selected' }).executionFiles).toEqual(files)
    }
    const shadow = planUnitSelection({ ...base, event: ready, mode: 'shadow' })
    const selected = planUnitSelection({ ...base, event: ready, mode: 'selected' })
    expect(planUnitSelection({ ...base, event: ready, mode: 'full' }).candidateFiles).toEqual(files)
    expect(shadow.mode).toBe('shadow')
    expect(shadow.executionFiles).toEqual(files)
    expect(shadow.candidateFiles).toEqual(selected.executionFiles)
    expect(selected.mode).toBe('selected')
    expect(selected.executionFiles).not.toContain('src/unrelated.test.ts')
    expect(selected.shards).toEqual([{ index: 1, count: 1 }])
  })

  it('keeps configured full capacity while capping the selected matrix', () => {
    const expandedSources = new Map(sources)
    for (let index = 0; index < 5; index++) {
      expandedSources.set(`src/additional-${index}.test.ts`, `import './leaf'`)
    }
    const expandedFiles = [...expandedSources.keys()]
      .filter((file) => file.endsWith('.test.ts'))
      .sort()
    const base = {
      files: expandedFiles,
      changed: ['src/leaf.ts'],
      graph: graphOf(expandedSources),
      event: ready,
      fullShardCount: 10,
      timings: Object.fromEntries(expandedFiles.map((file) => [file, 1_800_000]))
    }
    const full = planUnitSelection({ ...base, mode: 'full' })
    expect(full.executionFiles).toEqual(expandedFiles)
    expect(full.shards).toHaveLength(10)
    const selected = planUnitSelection({ ...base, mode: 'selected' })
    expect(selected.shards).toHaveLength(FULL_SHARD_COUNT)
    expect(selected.executionFiles).toEqual(
      selectUnitFiles(expandedFiles, ['src/leaf.ts'], base.graph).files
    )
  })
})
