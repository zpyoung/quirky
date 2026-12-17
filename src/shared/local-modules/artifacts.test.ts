import { describe, expect, it } from 'vitest'
import {
  LOCAL_MODULE_ORIGIN,
  LocalModuleAckSchema,
  LocalModuleBuildInputSchema,
  LocalModuleBuildSchema,
  LocalModuleGraphSchema,
  LocalModuleIdSchema,
  LocalModuleSnapshotSchema,
  type LocalModuleEntry
} from './artifacts'

const id = 'src/renderer/src/components/Menu.tsx'
const digest = '0'.repeat(64)
const hash = '1'.repeat(64)
const version = { bindingId: 'binding-1', epoch: 1, sequence: 2, baseRevision: 3 }
const entry: LocalModuleEntry = {
  id,
  digest,
  kind: 'component',
  imports: [
    { spec: 'react', key: 'react', names: ['useState'] },
    {
      spec: '../worklet?worker&url',
      key: 'src/renderer/src/worklet.ts?worker&url',
      names: ['default'],
      lazy: true,
      reexport: true
    }
  ],
  exports: ['Menu']
}
const graph = { abi: 1, modules: { [id]: entry }, packages: { react: ['useState'] } }
const compiled = {
  ...entry,
  body: 'export const Menu = () => null',
  hash,
  style: { body: '.menu { display: grid }', hash }
}
const asset = {
  id: 'resources/image.png?url',
  kind: 'asset',
  digest,
  imports: [],
  exports: ['default'],
  body: 'AAE=',
  hash
}
const build = { ...version, modules: [compiled, asset] }
const snapshotModule = {
  id,
  kind: 'component',
  bindingId: version.bindingId,
  digest,
  url: `${LOCAL_MODULE_ORIGIN}/abc/module.js`,
  styleUrl: `${LOCAL_MODULE_ORIGIN}/abc/style.css`
}
const snapshot = { revision: 4, modules: [snapshotModule], chatOverride: false }

describe('local module ID trust boundary', () => {
  it.each([
    'src/renderer/src/worker.ts?worker&url',
    'resources/icons/one..two.svg?raw=true',
    'src/shared/.fixture.ts'
  ])('preserves canonical ID %s without rewriting query variants', (value) => {
    expect(LocalModuleIdSchema.parse(value)).toBe(value)
  })

  it.each([
    '../outside.ts',
    '/src/menu.ts',
    'C:/src/menu.ts',
    'src\\menu.ts',
    'src//menu.ts',
    'src/./menu.ts',
    'src/../menu.ts',
    'src/.. /menu.ts',
    'src/%2e%2e/menu.ts',
    'src/%252e%252e/menu.ts',
    'src/menu.ts#fragment',
    'src/menu.ts?',
    'src/menu.ts?worker&&url',
    'src/menu.ts?worker=..',
    'src/menu.ts?worker=../escape',
    'src/menu.ts?worker=%2e%2e%2fescape',
    'src/menu.ts?worker=..\\escape',
    'src/menu.ts?worker=url#fragment',
    'src/menu.ts?worker?url',
    '__proto__',
    'constructor'
  ])('rejects noncanonical or unsafe ID %s', (value) => {
    expect(LocalModuleIdSchema.safeParse(value).success).toBe(false)
  })
})

describe('compiler-to-host local module artifacts', () => {
  it('accepts lazy worker imports and builds containing separate asset and style bodies', () => {
    expect(LocalModuleGraphSchema.parse(graph).modules[id]?.imports).toEqual(entry.imports)
    const parsed = LocalModuleBuildSchema.parse({
      ...build,
      modules: [
        ...build.modules,
        {
          id: 'src/renderer/src/worklet.ts?worker&url',
          kind: 'worker',
          digest,
          imports: [],
          exports: ['default'],
          body: 'self.onmessage = () => {}',
          hash
        }
      ]
    })
    expect(parsed.modules.map(({ id: moduleId, kind }) => [moduleId, kind])).toEqual([
      [id, 'component'],
      [asset.id, 'asset'],
      ['src/renderer/src/worklet.ts?worker&url', 'worker']
    ])
    expect(parsed.modules[0]?.style?.body).toBe(compiled.style.body)
  })

  it('rejects unsupported graph ABI, mismatched keys and unsafe resolved imports', () => {
    expect(LocalModuleGraphSchema.safeParse({ ...graph, abi: 2 }).success).toBe(false)
    expect(
      LocalModuleGraphSchema.safeParse({ ...graph, modules: { 'src/other.ts': entry } }).success
    ).toBe(false)
    expect(
      LocalModuleGraphSchema.safeParse({
        ...graph,
        modules: {
          [id]: { ...entry, imports: [{ spec: '../escape', key: '../escape', names: [] }] }
        }
      }).success
    ).toBe(false)
  })

  it('requires safe source keys and typed, non-negative version fields', () => {
    const input = { ...version, sources: { [id]: '<div />', 'resources/image.png': 'AAE=' } }
    expect(LocalModuleBuildInputSchema.parse(input).sources).toEqual(input.sources)
    for (const malformed of [
      { ...input, epoch: -1 },
      { ...input, sequence: Number.MAX_SAFE_INTEGER + 1 },
      { ...input, baseRevision: '3' },
      { ...input, sources: [{ id, body: '<div />' }] },
      { ...input, sources: { [id]: { body: '<div />' } } },
      { ...input, sources: { '../escape.ts': '' } },
      { ...input, sources: { ['__proto__']: '' } }
    ]) {
      expect(LocalModuleBuildInputSchema.safeParse(malformed).success).toBe(false)
    }
  })

  it('rejects unknown keys, incomplete content records and duplicate artifacts', () => {
    for (const malformed of [
      { ...build, extra: true },
      { ...build, modules: { [id]: compiled } },
      { ...build, modules: [compiled, { ...compiled, hash: '2'.repeat(64) }] },
      { ...build, modules: [{ ...compiled, hash: 'not-a-digest' }] },
      { ...build, modules: [{ ...compiled, style: { body: 'div {}' } }] },
      { ...build, modules: [{ ...compiled, imports: [{ ...entry.imports[0], lazy: 'true' }] }] },
      { ...build, modules: [{ ...asset, body: '@@@@' }] },
      { ...build, modules: [{ ...asset, body: 'AAE' }] }
    ]) {
      expect(LocalModuleBuildSchema.safeParse(malformed).success).toBe(false)
    }
  })
})

describe('renderer delivery', () => {
  it('rejects compiler bytes and only accepts URLs in the main artifact origin', () => {
    expect(LocalModuleSnapshotSchema.parse(snapshot).modules[0]?.styleUrl).toBe(
      snapshotModule.styleUrl
    )
    expect(
      LocalModuleSnapshotSchema.safeParse({
        ...snapshot,
        modules: [snapshotModule, snapshotModule]
      }).success
    ).toBe(false)
    expect(
      LocalModuleSnapshotSchema.safeParse({
        ...snapshot,
        modules: [{ ...snapshotModule, body: compiled.body }]
      }).success
    ).toBe(false)
    for (const url of [
      'https://example.com/module.js',
      'file:///tmp/module.js',
      'javascript:alert(1)',
      `${LOCAL_MODULE_ORIGIN}.example.com/abc/module.js`,
      `${LOCAL_MODULE_ORIGIN}/abc/../module.js`,
      `${LOCAL_MODULE_ORIGIN}/abc/%2e%2e/module.js`,
      `${LOCAL_MODULE_ORIGIN}/abc/module.js?redirect=elsewhere`
    ]) {
      expect(
        LocalModuleSnapshotSchema.safeParse({ ...snapshot, modules: [{ ...snapshotModule, url }] })
          .success
      ).toBe(false)
    }
  })

  it('allows a failure acknowledgment to identify the failing module, but not a success', () => {
    const failure = { revision: 4, error: 'Import failed', failedId: id }
    expect(LocalModuleAckSchema.parse(failure)).toEqual(failure)
    expect(LocalModuleAckSchema.safeParse({ revision: 4, failedId: id }).success).toBe(false)
    expect(LocalModuleAckSchema.safeParse({ ...failure, failedId: '../escape.ts' }).success).toBe(
      false
    )
  })
})
