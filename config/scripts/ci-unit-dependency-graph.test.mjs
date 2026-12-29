import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildUnitDependencyGraph,
  collectUnitDependencyGraph,
  unitConsumers,
  unitSourceReaders
} from './ci-unit-dependency-graph.mjs'
import { selectUnitFiles } from './ci-unit-selection.mjs'

const temporary = []
afterEach(() => {
  for (const root of temporary.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function fixture(extra = {}) {
  const root = mkdtempSync(join(tmpdir(), 'unit-workspace-graph-'))
  temporary.push(root)
  const manifest = (name, source) =>
    JSON.stringify({
      name,
      exports: {
        '.': { 'quirky-source': source, types: './dist/index.d.ts', default: './dist/index.js' }
      }
    })
  const files = {
    'pnpm-workspace.yaml': 'packages:\n  - src/packages/*\n',
    'src/packages/process-host/package.json': manifest(
      '@quirky/process-host',
      './src/run-process.ts'
    ),
    'src/packages/process-host/src/run-process.ts':
      "import { value } from '@quirky/byte-buffer'; export { value }; throw Error('source must not execute')",
    'src/packages/process-host/dist/index.js': 'throw Error("stale output")',
    'src/packages/byte-buffer/package.json': manifest(
      '@quirky/byte-buffer',
      './src/byte-buffer.ts'
    ),
    'src/packages/byte-buffer/src/byte-buffer.ts': 'export const value = 1',
    'src/consumer.test.ts': "import '@quirky/process-host'",
    'src/dynamic.test.ts': "import('@quirky/process-host')",
    'src/require.test.ts': "require('@quirky/process-host')",
    'src/type.test.ts': "import type { value } from '@quirky/process-host'",
    'src/unrelated.test.ts': 'export const unrelated = true',
    ...extra
  }
  for (const [file, source] of Object.entries(files)) {
    const path = join(root, file)
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, source)
  }
  return root
}

it('tracks transitive public workspace source consumers including type and dynamic imports', () => {
  const graph = collectUnitDependencyGraph(fixture())
  const affected = unitConsumers(['src/packages/byte-buffer/src/byte-buffer.ts'], graph.reverse)
  expect([...affected].filter((file) => file.endsWith('.test.ts')).sort()).toEqual([
    'src/consumer.test.ts',
    'src/dynamic.test.ts',
    'src/require.test.ts',
    'src/type.test.ts'
  ])
  expect(graph.files.has('src/packages/process-host/dist/index.js')).toBe(false)
})

it('tracks a standalone plugin consuming an unbuilt public JavaScript entry point', () => {
  const manifest = 'src/packages/plugin-sdk/package.json'
  const entry = 'src/packages/plugin-sdk/test.js'
  const consumer = 'plugins/example/release.test.mjs'
  const graph = collectUnitDependencyGraph(
    fixture({
      [manifest]: JSON.stringify({
        name: '@quirky/plugin-sdk',
        exports: { './test': './test.js' }
      }),
      [entry]: 'export const preparePlugin = () => {}',
      [consumer]: "import { preparePlugin } from '@quirky/plugin-sdk/test'"
    })
  )
  for (const input of [manifest, entry]) {
    expect(unitConsumers([input], graph.reverse).has(consumer)).toBe(true)
  }
})

it('tracks package manifests as inputs to all public consumers', () => {
  const graph = collectUnitDependencyGraph(fixture())
  const tests = [...graph.files].filter((file) => file.endsWith('.test.ts')).sort()
  for (const manifest of [
    'src/packages/process-host/package.json',
    'src/packages/byte-buffer/package.json'
  ]) {
    const affected = unitConsumers([manifest], graph.reverse)
    expect(tests.filter((file) => affected.has(file))).toEqual(
      tests.filter((file) => file !== 'src/unrelated.test.ts')
    )
  }
})

it.each(['@quirky/unknown', '@quirky/process-host/private'])(
  'does not silently drop unresolved internal imports: %s',
  (specifier) => {
    expect(() =>
      collectUnitDependencyGraph(fixture({ 'src/consumer.test.ts': `import '${specifier}'` }))
    ).toThrow('No public quirky-source export')
  }
)

it.each([
  [
    'an assigned native loader',
    'src/main/windows-native-registry.ts',
    "import { createRequire } from 'node:module'; const requireFromMain = createRequire(__filename); export const loadWindowsNativeRegistry = () => requireFromMain('@quirky/windows-registry')",
    'src/main/windows-registry-addon.test.ts',
    "import { loadWindowsNativeRegistry } from './windows-native-registry'"
  ],
  [
    'a direct loader with a runtime serializer path',
    'src/main/daemon/serialize-grid-roundtrip.ts',
    "import { createRequire } from 'node:module'; export const loadOldSerializer = (path) => createRequire(import.meta.url)(path)",
    'src/main/daemon/serialize-grid.differential.fuzz.test.ts',
    "import { loadOldSerializer } from './serialize-grid-roundtrip'"
  ],
  [
    'a module namespace whose computed loader escapes through an object',
    'src/main/stored-native-loader.ts',
    "import * as hostModule from 'node:module'; const native = hostModule; const load = native['create' + 'Require'](__filename); const api = { load }; export const open = (path) => api.load(path)",
    'src/main/stored-native-loader.test.ts',
    "import { open } from './stored-native-loader'"
  ],
  [
    'an optional builtin loader',
    'src/main/sqlite/sync-database.ts',
    "export const isSqliteAvailable = () => process.getBuiltinModule?.('node:sqlite')",
    'src/main/sqlite/sync-database-portability.test.ts',
    "import { isSqliteAvailable } from './sync-database'"
  ],
  [
    'an assigned builtin loader',
    'src/main/sqlite/assigned-reader.ts',
    "const getBuiltin = process.getBuiltinModule; export const sqlite = () => getBuiltin('node:sqlite')",
    'src/main/sqlite/assigned-reader.test.ts',
    "import { sqlite } from './assigned-reader'"
  ]
])(
  'fails closed when an ambiguous native-loading module changes: %s',
  (_label, owner, source, consumer, testSource) => {
    const graph = collectUnitDependencyGraph(
      fixture({
        [owner]: source,
        [consumer]: testSource,
        'src/selected-input.ts': 'export const value = 1',
        'src/selected-input.test.ts': "import { value } from './selected-input'"
      })
    )
    const tests = [...graph.files].filter((file) => file.endsWith('.test.ts')).sort()
    expect(selectUnitFiles(tests, [owner], graph)).toMatchObject({ full: true, files: tests })
    expect(selectUnitFiles(tests, ['src/selected-input.ts'], graph)).toMatchObject({
      full: false,
      files: ['src/selected-input.test.ts']
    })
  }
)

function selectFixture(sources, changed) {
  const graph = { ...buildUnitDependencyGraph(sources), files: new Set(sources.keys()) }
  const tests = [...sources.keys()].filter((file) => file.endsWith('.test.ts')).sort()
  return selectUnitFiles(tests, changed, graph).files
}

describe('unit graph import resolution', () => {
  it('keeps path aliases, emitted TS extensions, mocks, and assets in the affected graph', () => {
    const sources = new Map([
      ['src/renderer/src/feature.ts', 'export const feature = 1'],
      ['src/feature-bundle.test.ts', "import '/src/renderer/src/feature.js?raw'"],
      ['src/feature-mock.test.ts', "vi.mock('@renderer/feature')"],
      ['src/feature-url.test.ts', "new URL('./renderer/src/feature.ts', import.meta.url)"],
      ['src/unrelated.test.ts', 'export const unrelated = true']
    ])
    expect(selectFixture(sources, ['src/renderer/src/feature.ts'])).toEqual([
      'src/feature-bundle.test.ts',
      'src/feature-mock.test.ts',
      'src/feature-url.test.ts'
    ])
  })

  it('keeps consumers of either plausible extension without retaining unrelated test files', () => {
    const sources = new Map([
      ['src/component.tsx', 'export const component = 1'],
      ['src/component.js', 'export const component = 2'],
      ['src/consumer.test.ts', "import './component'"],
      ['src/unrelated.test.ts', 'export const unrelated = true']
    ])
    expect(selectFixture(sources, ['src/component.tsx'])).toEqual(['src/consumer.test.ts'])
  })

  it('does not fan out filesystem imports, but keeps direct runtime and erased consumers', () => {
    const sources = new Map([
      ['src/entry.ts', 'export const selected = true'],
      ['src/entry.test.ts', "import './entry'"],
      [
        'src/filesystem.ts',
        "import { readFileSync } from 'node:fs'; export type File = string; export const read = readFileSync"
      ],
      ['src/types-only.test.ts', "import type { File } from './filesystem'"],
      [
        'src/mixed.test.ts',
        "import type { File } from './filesystem'; import { read } from './filesystem'"
      ],
      [
        'src/unrelated.test.ts',
        'export const unrelated = globalThis; new URL("https://example.com")'
      ]
    ])
    expect(selectFixture(sources, ['src/entry.ts'])).toEqual(['src/entry.test.ts'])
    expect(selectFixture(sources, ['src/filesystem.ts'])).toEqual([
      'src/mixed.test.ts',
      'src/types-only.test.ts'
    ])
  })

  it('follows Vite glob inputs across environments without admitting nonmatching files', () => {
    const sources = new Map([
      ['src/renderer/src/lib/modules/one.ts', 'export const one = true'],
      ['src/renderer/src/lib/modules/two.tsx', 'export const two = true'],
      ['src/renderer/src/lib/modules/unrelated.ts', 'export const unrelated = true'],
      [
        'src/main/reader.ts',
        `export const modules = import.meta.glob([
        '/src/renderer/src/lib/modules/one*.ts',
        '@renderer/lib/modules/two.tsx'
      ])`
      ],
      ['src/main/reader.test.ts', "import './reader'"],
      ['src/renderer/src/lib/modules/unrelated.test.ts', "import './unrelated'"]
    ])
    expect(selectFixture(sources, ['src/renderer/src/lib/modules/one.ts'])).toEqual([
      'src/main/reader.test.ts'
    ])
    expect(selectFixture(sources, ['src/renderer/src/lib/modules/two.tsx'])).toEqual([
      'src/main/reader.test.ts'
    ])
    expect(selectFixture(sources, ['src/renderer/src/lib/modules/unrelated.ts'])).toEqual([
      'src/renderer/src/lib/modules/unrelated.test.ts'
    ])
  })

  it('uses the mobile alias for phone modules without importing their desktop namesakes', () => {
    const sources = new Map([
      ['src/renderer/src/lib/feature.ts', 'export const desktop = true'],
      ['src/renderer/src/lib/feature.test.ts', "import './feature'"],
      ['mobile/src/lib/feature.ts', 'export const phone = true'],
      ['mobile/src/feature-wrapper.ts', "export * from '@/lib/feature'"],
      ['src/mobile-wrapper.test.ts', "import '../mobile/src/feature-wrapper'"]
    ])
    expect(selectFixture(sources, ['src/renderer/src/lib/feature.ts'])).toEqual([
      'src/renderer/src/lib/feature.test.ts'
    ])
  })

  it('treats both literal branches of a computed import as dependencies, not global readers', () => {
    const sources = new Map([
      ['src/cli/target.ts', 'export const result = true'],
      ['src/cli/target.test.ts', "import './target'"],
      ['src/cli/one.ts', 'export const one = true'],
      ['src/cli/two.ts', 'export const two = true'],
      ['src/shared/choice.test.ts', "import(flag ? '../cli/one' : '../cli/two')"]
    ])
    expect(selectFixture(sources, ['src/cli/one.ts'])).toEqual(['src/shared/choice.test.ts'])
    expect(selectFixture(sources, ['src/cli/target.ts'])).toEqual(['src/cli/target.test.ts'])
  })

  it('tracks documentation path reads without parsing markdown as code', () => {
    const sources = new Map([
      ['README.md', '# Title\nimport ghost from "./ghost"'],
      ['docs/guide.md', '# Guide'],
      [
        'config/scripts/check-docs.mjs',
        "import { readFileSync } from 'node:fs'; readFileSync('README.md', 'utf8'); readFileSync('docs/guide.md', 'utf8')"
      ],
      ['config/scripts/check-docs.test.mjs', "import './check-docs.mjs'"],
      ['src/unrelated.test.ts', 'export const unrelated = true']
    ])
    const graph = buildUnitDependencyGraph(sources)
    expect(unitSourceReaders('README.md', graph.pathReaders)).toEqual(
      new Set(['config/scripts/check-docs.mjs'])
    )
    expect(unitSourceReaders('docs/guide.md', graph.pathReaders)).toEqual(
      new Set(['config/scripts/check-docs.mjs'])
    )
    expect(graph.unresolved.has('README.md')).toBe(false)
  })

  it('collects root and docs markdown as graph nodes', () => {
    const graph = collectUnitDependencyGraph(
      fixture({
        'README.md': '# Title',
        'docs/guide.md': '# Guide',
        'src/docs-reader.test.ts':
          "import { readFileSync } from 'node:fs'; readFileSync('docs/guide.md', 'utf8')"
      })
    )
    expect(graph.files.has('README.md')).toBe(true)
    expect(graph.files.has('docs/guide.md')).toBe(true)
    expect(unitSourceReaders('docs/guide.md', graph.pathReaders)).toEqual(
      new Set(['src/docs-reader.test.ts'])
    )
  })

  it('retains known readers of a deleted document alongside source coverage', () => {
    const root = fixture({
      'docs/guide.md': '# Removed',
      'src/docs-reader.test.ts':
        "import { readFileSync } from 'node:fs'; readFileSync('docs/guide.md', 'utf8')",
      'src/changed.ts': 'export const changed = true',
      'src/changed.test.ts': "import './changed'"
    })
    rmSync(join(root, 'docs/guide.md'))
    const graph = collectUnitDependencyGraph(root, { dataPaths: ['docs/guide.md'] })
    expect(
      selectUnitFiles(
        ['src/changed.test.ts', 'src/docs-reader.test.ts', 'src/unrelated.test.ts'],
        ['src/changed.ts', 'docs/guide.md'],
        graph
      )
    ).toMatchObject({ full: false, files: ['src/changed.test.ts', 'src/docs-reader.test.ts'] })
  })

  it('keeps an integration dependency found only on the base side', () => {
    const integration = 'config/scripts/verify-packaged-daemon-entry.test.mjs'
    const input = 'config/scripts/entry.mjs'
    const root = fixture({
      [input]: 'export const entry = true',
      'config/scripts/caller.mjs': "import './entry.mjs'",
      [integration]: "import './caller.mjs'",
      'config/scripts/entry.test.mjs': "import './entry.mjs'"
    })
    const tests = [integration, 'config/scripts/entry.test.mjs', 'src/unrelated.test.ts']
    const headOnly = collectUnitDependencyGraph(root)
    expect(selectUnitFiles(tests, [input], headOnly).files).not.toContain(integration)
    const both = collectUnitDependencyGraph(root, {
      baseIntegrationSources: new Map([[integration, "import './entry.mjs'"]]),
      changed: [input]
    })
    expect(selectUnitFiles(tests, [input], both)).toMatchObject({
      full: false,
      files: [integration, 'config/scripts/entry.test.mjs']
    })
  })

  it('keeps consumers that import the edited source through a tracked link', () => {
    const root = fixture({
      'src/linked.ts': 'export const linked = 1',
      'src/link-consumer.test.ts': "import './source-link'"
    })
    symlinkSync('linked.ts', join(root, 'src/source-link.ts'))
    const graph = collectUnitDependencyGraph(root)
    const tests = [...graph.files].filter((file) => file.endsWith('.test.ts')).sort()
    const selected = selectUnitFiles(tests, ['src/linked.ts'], graph).files
    expect(selected).toContain('src/link-consumer.test.ts')
    expect(selected).not.toContain('src/unrelated.test.ts')
  })
})
