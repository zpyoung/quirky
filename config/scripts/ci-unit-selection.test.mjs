import { describe, expect, it, vi } from 'vitest'
import { buildUnitDependencyGraph } from './ci-unit-dependency-graph.mjs'
import { planUnitSelection, selectUnitFiles } from './ci-unit-selection.mjs'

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

describe('affected unit selection', () => {
  it('follows immediate callers, literal dynamic imports and requires, and known path readers', () => {
    expect(selectUnitFiles(files, ['src/leaf.ts'], graph).files).toEqual([
      'src/consumer.test.ts',
      'src/dynamic.test.ts',
      'src/require.test.ts',
      'src/scan.test.ts'
    ])
  })

  it('keeps changed standalone specs without unrelated static or ambient readers', () => {
    expect(selectUnitFiles(files, ['src/unrelated.test.ts'], graph).files).toEqual([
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

  it('keeps cross-environment source readers, not every suite with filesystem access', () => {
    const changed = 'src/renderer/src/lib/document-title.ts'
    const scoped = new Map([
      [changed, 'export const title = "Quirky"'],
      ['src/renderer/src/lib/document-title.test.ts', "import './document-title'"],
      [
        'src/main/agent-hooks/title-probe.ts',
        `import { readFileSync } from 'node:fs'
        export const title = readFileSync('src/renderer/src/lib/document-title.ts', 'utf8')`
      ],
      ['src/main/agent-hooks/title-probe.test.ts', "import './title-probe'"],
      [
        'src/main/plugins/input-root.ts',
        `import { join } from 'node:path'
        export const root = join(process.cwd(), 'src', 'renderer', 'src', 'lib')`
      ],
      [
        'src/main/plugins/source-file.ts',
        `import { readFileSync } from 'node:fs'
        import { root } from './input-root'
        export const open = (name) => readFileSync(root + '/' + name, 'utf8')`
      ],
      ['src/main/plugins/source-file.test.ts', "import './source-file'"],
      [
        'src/main/persistence/profile.test.ts',
        `import { readFileSync } from 'node:fs'
        readFileSync(profileFile, 'utf8')`
      ],
      [
        'src/main/ssh/host.test.ts',
        `import { readFileSync } from 'node:fs'
        readFileSync(hostKey, 'utf8')`
      ],
      [
        'src/main/agent-hooks/unrelated.test.ts',
        `import { readFileSync } from 'node:fs'
        readFileSync(logPath, 'utf8')`
      ],
      [
        'config/probe.ts',
        `import { readFileSync } from 'node:fs'
        export const read = (path) => readFileSync(path, 'utf8')`
      ],
      ['config/probe.test.mjs', "import './probe'"],
      ['src/renderer/src/lib/unrelated.test.ts', 'export const unrelated = true']
    ])
    const tests = [...scoped.keys()].filter((file) => /\.test\./.test(file))
    expect(selectUnitFiles(tests, [changed], graphOf(scoped))).toMatchObject({
      full: false,
      files: [
        'src/renderer/src/lib/document-title.test.ts',
        'src/main/agent-hooks/title-probe.test.ts',
        'src/main/plugins/source-file.test.ts'
      ]
    })
  })

  it('keeps CLI runtime consumers without pulling in unspecified filesystem probes', () => {
    const changed = 'src/cli/print-result.ts'
    const scoped = new Map([
      [changed, 'export const print = () => undefined'],
      ['src/cli/print-result.test.ts', "import './print-result'"],
      ['src/cli/fixture-reader.test.ts', "import { readdirSync } from 'node:fs'; readdirSync(dir)"],
      ['src/main/terminal-provider.test.ts', `import '../cli/print-result'`],
      ['src/main/ssh/key-file.test.ts', "import { readFileSync } from 'node:fs'; readFileSync(key)"]
    ])
    const tests = [...scoped.keys()].filter((file) => file.endsWith('.test.ts'))
    expect(selectUnitFiles(tests, [changed], graphOf(scoped))).toMatchObject({
      full: false,
      files: [tests[0], tests[2]]
    })
  })

  it('does not fan out to unrelated module loaders but fails closed for an ambiguous edit', () => {
    const changed = 'src/renderer/src/lib/entry.ts'
    const scoped = new Map([
      [changed, 'export const value = true'],
      ['src/renderer/src/lib/entry.test.ts', "import './entry'"],
      ['src/main/plugins/load.ts', 'export const load = (name) => import(name)'],
      ['src/main/plugins/load.test.ts', "import './load'"],
      ['src/shared/unrelated.test.ts', 'export const unrelated = true']
    ])
    const tests = [...scoped.keys()].filter((file) => file.endsWith('.test.ts'))
    expect(selectUnitFiles(tests, [changed], graphOf(scoped))).toMatchObject({
      full: false,
      files: tests.slice(0, 1)
    })
    for (const source of ['export const load = (name) => import(name)', "import './missing'"]) {
      scoped.set(changed, source)
      expect(selectUnitFiles(tests, [changed], graphOf(scoped))).toMatchObject({
        full: true,
        files: tests
      })
    }
  })

  it('preserves erased consumers without granting runtime coverage to types-only imports', () => {
    const changed = 'src/renderer/src/lib/format-options.ts'
    const scoped = new Map([
      [changed, 'export type Options = string'],
      ['src/renderer/src/lib/types.test.ts', "import { type Options } from './format-options'"],
      [
        'src/main/bridge.test.ts',
        "type Command = import('../renderer/src/lib/format-options').Options"
      ],
      ['src/shared/unrelated.test.ts', 'export const unrelated = true']
    ])
    const tests = [...scoped.keys()].filter((file) => file.endsWith('.test.ts'))
    expect(selectUnitFiles(tests, [changed], graphOf(scoped))).toMatchObject({ full: true })
    scoped.set('src/renderer/src/lib/options.test.ts', "import './format-options'")
    tests.push('src/renderer/src/lib/options.test.ts')
    expect(selectUnitFiles(tests, [changed], graphOf(scoped))).toMatchObject({
      full: false,
      files: tests.filter((file) => file !== 'src/shared/unrelated.test.ts')
    })
  })

  it('does not narrow renderer inputs consumed by the separate mobile workflow', () => {
    const changed = 'src/renderer/src/lib/title.ts'
    const scoped = new Map([
      [changed, 'export const title = true'],
      ['src/renderer/src/lib/title.test.ts', "import './title'"],
      ['mobile/src/screen.tsx', "import '../../src/renderer/src/lib/title'"],
      ['src/shared/unrelated.test.ts', 'export const unrelated = true']
    ])
    const tests = [changed.replace('.ts', '.test.ts'), 'src/shared/unrelated.test.ts']
    expect(selectUnitFiles(tests, [changed], graphOf(scoped))).toMatchObject({
      full: true,
      files: tests
    })
  })

  it('treats setup source reads as global but not alias lookup roots', () => {
    const changed = 'src/renderer/src/lib/title.ts'
    const scoped = new Map([
      [changed, 'export const title = true'],
      ['src/renderer/src/lib/title.test.ts', "import './title'"],
      ['src/shared/unrelated.test.ts', 'export const unrelated = true'],
      [
        'config/vitest.config.ts',
        `import { resolve } from 'node:path'
        export const aliases = [{ find: '@renderer', replacement: resolve('src/renderer/src') }]`
      ]
    ])
    const tests = [changed.replace('.ts', '.test.ts'), 'src/shared/unrelated.test.ts']
    expect(selectUnitFiles(tests, [changed], graphOf(scoped))).toMatchObject({
      full: false,
      files: tests.slice(0, 1)
    })
    scoped.set(
      'config/vitest.config.ts',
      `import { readFileSync } from 'node:fs'
      export const source = readFileSync('src/renderer/src/lib/title.ts', 'utf8')`
    )
    expect(selectUnitFiles(tests, [changed], graphOf(scoped))).toMatchObject({
      full: true,
      files: tests
    })
  })

  it('does not treat test-only discovery globs as reads of every source in a directory', () => {
    const input = 'src/renderer/src/name.ts'
    const spec = 'src/renderer/src/name.test.ts'
    const inventory = new Map([
      [input, 'export const name = "File"'],
      [spec, "import './name'"],
      ['src/other.test.ts', 'export const other = true'],
      [
        'config/vitest.config.ts',
        "export const include = ['src/renderer/**/*.test.ts', 'config/scripts/**/*.test.mjs']"
      ],
      ['config/scripts/name.test.mjs', "import '../../src/renderer/src/name'"]
    ])
    const tests = [spec, 'config/scripts/name.test.mjs', 'src/other.test.ts']
    expect(selectUnitFiles(tests, [input], graphOf(inventory))).toMatchObject({
      full: false,
      files: tests.slice(0, 2)
    })
  })

  it('follows imports of a source reader without treating its own source as changed', () => {
    const input = 'src/renderer/src/label.ts'
    const spec = 'src/renderer/src/label.test.ts'
    const reader = 'tests/fixtures/reader.ts'
    const graph = graphOf(
      new Map([
        [input, 'export const label = "New"'],
        [spec, "import './label'"],
        [reader, `import { readFileSync } from 'node:fs'; readFileSync('${input}')`],
        ['src/main/reader.test.ts', "import '../../tests/fixtures/reader'"],
        ['config/vitest.config.ts', "export const excluded = 'tests/fixtures/'"],
        ['mobile/src/placeholder.ts', "export const placeholder = 'src/renderer'"],
        ['src/unrelated.test.ts', 'export const other = true']
      ])
    )
    const tests = [spec, 'src/main/reader.test.ts', 'src/unrelated.test.ts']
    expect(selectUnitFiles(tests, [input], graph)).toMatchObject({
      full: false,
      files: tests.slice(0, 2)
    })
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
      ['src/packages/process-host/src/run-process.ts'],
      ['mobile/src/feature.ts'],
      ['config/scripts/run-vitest.mjs'],
      ['config/scripts/ci-unit-plan.mjs'],
      ['config/scripts/ci-unit-selection.mjs']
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

  it('ignores unread docs mixed with a source change', () => {
    const mixed = new Map(sources)
    for (let index = 0; index < 21; index++) {
      mixed.set(`docs/guide-${index}.md`, '# Guide')
    }
    const changed = ['src/leaf.ts', ...[...mixed.keys()].filter((f) => f.startsWith('docs/'))]
    expect(selectUnitFiles(files, changed, graphOf(mixed))).toEqual(
      selectUnitFiles(files, ['src/leaf.ts'], graphOf(mixed))
    )
    expect(selectUnitFiles(files, changed, graphOf(mixed)).full).toBe(false)
    // A docs path absent from the completed graph has invisible readers: fail closed.
    expect(selectUnitFiles(files, changed, graph)).toMatchObject({ full: true, files })
    expect(selectUnitFiles(files, ['docs/guide-0.md'], graphOf(mixed))).toMatchObject({
      full: true,
      files
    })
  })

  it('does not widen because many independently covered source files changed', () => {
    const scoped = new Map(sources)
    const changed = []
    const expected = []
    for (let index = 0; index < 25; index++) {
      const name = `module-${index}`
      scoped.set(`src/${name}.ts`, 'export const value = 1')
      scoped.set(`src/${name}.test.ts`, `import './${name}'`)
      changed.push(`src/${name}.ts`)
      expected.push(`src/${name}.test.ts`)
    }
    expect(selectUnitFiles([...files, ...expected], changed, graphOf(scoped))).toMatchObject({
      full: false,
      files: expected
    })
  })

  it('honors safe metadata and dependency isolation without dropping focused source tests', () => {
    const isolated = ['AGENTS.md', 'pnpm-lock.yaml']
    const selection = selectUnitFiles(files, [...isolated, 'src/leaf.ts'], graph, { isolated })
    expect(selection.full).toBe(false)
    expect(selection.files).toEqual(selectUnitFiles(files, ['src/leaf.ts'], graph).files)
  })

  it('does not fan out root units when all paths have separate verification', () => {
    const paths = ['AGENTS.md', 'mobile/src/screen.tsx']
    const loadGraph = vi.fn(() => graph)
    expect(selectUnitFiles(files, paths, loadGraph, { isolated: paths })).toMatchObject({
      full: false,
      files: []
    })
    expect(loadGraph).not.toHaveBeenCalled()
  })

  it('keeps desktop consumers of independently verified code and falls back to the owner contract without readers', () => {
    const plugin = 'plugins/code-intelligence/src/gaps-provider.ts'
    const mobile = 'mobile/src/phone-only.ts'
    const desktop = 'src/main/behavior-review/requirement-gaps.integration.test.ts'
    const mobileContract = 'config/scripts/mobile-test-change-scope.test.mjs'
    const pluginContract = 'config/scripts/plugin-imports.test.mjs'
    const mobileTest = 'mobile/src/phone-only.test.ts'
    const scoped = graphOf(
      new Map([
        [plugin, 'export const gaps = true'],
        [mobile, 'export const mobile = true'],
        [mobileTest, "import './phone-only'"],
        [desktop, "import '../../../plugins/code-intelligence/src/gaps-provider'"],
        [mobileContract, 'export const fixture = true'],
        [pluginContract, 'export const fixture = true'],
        ['src/unrelated.test.ts', 'export const unrelated = true']
      ])
    )
    const discovered = [desktop, mobileContract, pluginContract, 'src/unrelated.test.ts']
    const owned = [plugin, mobile, mobileTest]
    expect(selectUnitFiles(discovered, [plugin], scoped, { owned })).toMatchObject({
      full: false,
      files: [desktop]
    })
    expect(selectUnitFiles(discovered, [mobile, mobileTest], scoped, { owned })).toMatchObject({
      full: false,
      files: [mobileContract]
    })
    expect(
      selectUnitFiles(discovered, ['plugins/example/package.json'], scoped, {
        owned: ['plugins/example/package.json']
      })
    ).toMatchObject({ full: false, files: [pluginContract] })
  })

  it('keeps a directly affected integration on normal shards, but skips its second-hop match', () => {
    const integration = 'config/scripts/verify-packaged-daemon-entry.test.mjs'
    const ordinary = 'config/scripts/ordinary.test.mjs'
    const scoped = graphOf(
      new Map([
        ['config/scripts/entry.mjs', 'export const entry = true'],
        ['config/scripts/caller.mjs', "import './entry.mjs'"],
        [ordinary, "import './entry.mjs'; import './caller.mjs'"],
        [integration, "import './caller.mjs'"],
        ['src/other.test.ts', 'export const other = true']
      ])
    )
    const request = {
      files: [integration, ordinary, 'src/other.test.ts'],
      graph: scoped,
      event: ready,
      mode: 'selected',
      timings: { [integration]: 200_000, [ordinary]: 200_000 }
    }
    expect(
      planUnitSelection({ ...request, changed: ['config/scripts/entry.mjs'] }).executionFiles
    ).toEqual([ordinary])
    expect(planUnitSelection({ ...request, changed: ['config/scripts/caller.mjs'] })).toMatchObject(
      {
        executionFiles: [integration, ordinary],
        shards: [
          { index: 1, count: 2 },
          { index: 2, count: 2 }
        ]
      }
    )
  })

  it('includes owning authentication, recovery and remote transport contracts without widening unrelated tests', () => {
    const scoped = new Map(sources)
    const owners = [
      'src/main/runtime/rpc/device-key-auth.test.ts',
      'src/main/persistence/profile-state/writer.test.ts',
      'src/main/runtime/rpc/ws-transport.test.ts'
    ]
    for (const file of owners) {
      scoped.set(file, 'export const fixture = true')
    }
    const selected = selectUnitFiles([...files, ...owners], ['src/leaf.ts'], graphOf(scoped), {
      security: true,
      destructive: true,
      remote: true
    })
    expect(selected.full).toBe(false)
    expect(selected.files).toEqual(expect.arrayContaining(owners))
    expect(selected.files).not.toContain('src/unrelated.test.ts')
  })

  it('runs the reader of a docs path mixed with a source change', () => {
    const scoped = new Map(sources)
    scoped.set('docs/guide.md', '# Guide')
    scoped.set(
      'config/scripts/check-guide.mjs',
      "import { readFileSync } from 'node:fs'; readFileSync('docs/guide.md', 'utf8')"
    )
    scoped.set('config/scripts/check-guide.test.mjs', "import './check-guide.mjs'")
    const tests = [...scoped.keys()].filter((f) => f.includes('.test.')).sort()
    const selected = selectUnitFiles(tests, ['src/leaf.ts', 'docs/guide.md'], graphOf(scoped))
    expect(selected.full).toBe(false)
    expect(selected.files).toContain('config/scripts/check-guide.test.mjs')
    expect(selected.files).toContain('src/consumer.test.ts')
    expect(selected.files).not.toContain('src/unrelated.test.ts')
  })

  it('selects isolated tooling and source data inputs with proven coverage, else full', () => {
    const scoped = new Map(sources)
    scoped.set('config/scripts/tool.mjs', 'export const tool = true')
    scoped.set('config/scripts/tool.test.mjs', "import './tool.mjs'")
    scoped.set('config/scripts/orphan.mjs', 'export const orphan = true')
    scoped.set('src/data.json', '{"value":1}')
    scoped.set('src/data.test.ts', "import data from './data.json'")
    const tests = [...scoped.keys()].filter((f) => f.includes('.test.')).sort()
    const toolSelected = selectUnitFiles(tests, ['config/scripts/tool.mjs'], graphOf(scoped))
    expect(toolSelected.full).toBe(false)
    expect(toolSelected.files).toContain('config/scripts/tool.test.mjs')
    expect(toolSelected.files).not.toContain('src/unrelated.test.ts')
    expect(selectUnitFiles(tests, ['config/scripts/tool.test.mjs'], graphOf(scoped))).toMatchObject(
      {
        full: false,
        files: expect.arrayContaining(['config/scripts/tool.test.mjs'])
      }
    )
    expect(selectUnitFiles(tests, ['src/data.json'], graphOf(scoped)).files).toContain(
      'src/data.test.ts'
    )
    expect(selectUnitFiles(tests, ['config/scripts/orphan.mjs'], graphOf(scoped))).toMatchObject({
      full: true,
      files: tests
    })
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
    expect(selected.shards).toHaveLength(
      Math.min(base.fullShardCount, selected.executionFiles.length)
    )
    expect(selected.executionFiles).toEqual(
      selectUnitFiles(expandedFiles, ['src/leaf.ts'], base.graph).files
    )
  })
})
