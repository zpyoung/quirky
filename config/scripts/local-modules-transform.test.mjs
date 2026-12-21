import { runInNewContext } from 'node:vm'
import ts from 'typescript-api'
import { parseAst } from 'vite'
import { describe, expect, it } from 'vitest'
import { createModuleRegistry, factoryDefinition } from '../module-lab/module-registry.js'
import {
  compile,
  factoryLinkArguments,
  factorySource,
  instrument,
  resolveEdge
} from '../module-lab/transform.mjs'

const ID = 'src/renderer/src/components/fixture.ts'
const JSX_ID = `${ID}x`

function instantiate(id, compiled, dependencies = {}, options = {}) {
  const factory = runInNewContext(`(${factorySource(id, compiled)})`, {
    URL,
    document: { baseURI: 'file:///installed/out/renderer/local-index.html' }
  })
  const module = { exports: {} }
  factory(
    module,
    module.exports,
    (spec) => {
      if (!Object.hasOwn(dependencies, spec)) {
        throw new Error(`Unexpected static dependency: ${spec}`)
      }
      return dependencies[spec]
    },
    options.register ?? (() => {}),
    options.signature ?? (() => () => {}),
    options.lazy ??
      (() => {
        throw new Error('Unexpected lazy import')
      })
  )
  return module.exports
}

function installInstrumented(registry, id, source, dependencies = {}, providerTarget) {
  const code = instrument(id, compile(id, source), undefined, providerTarget)
  const { outputText } = ts.transpileModule(code, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: false
    }
  })
  const exports = {}
  const self = `./${id.split('/').at(-1)}`
  runInNewContext(outputText, {
    __quirkyLocalModules: registry,
    exports,
    require(spec) {
      if (spec === self) {
        return exports
      }
      if (!Object.hasOwn(dependencies, spec)) {
        throw new Error(`Unexpected installed dependency: ${spec}`)
      }
      return dependencies[spec]
    }
  })
  return exports
}

describe('local module transform', () => {
  it('normalizes aliases and Vite root paths without probing for extensions or index files', () => {
    expect(resolveEdge(ID, './sub/../helper')).toBe('src/renderer/src/components/helper')
    expect(resolveEdge(ID, '@renderer/settings/')).toBe('src/renderer/src/settings')
    expect(resolveEdge(ID, '/src/settings')).toBe('src/renderer/src/settings')
    expect(resolveEdge(ID, '@/logo.svg?url')).toBe('src/renderer/src/logo.svg')
    expect(resolveEdge(ID, '@/logo.svg?raw')).toBe('src/renderer/src/logo.svg?raw')
    expect(resolveEdge(ID, './worker?worker&url')).toBe(
      'src/renderer/src/components/worker?worker&url'
    )
    expect(resolveEdge(ID, './module.ts?url')).toBe('src/renderer/src/components/module.ts?url')
    expect(resolveEdge(ID, '@scope/package/entry')).toBe('@scope/package/entry')
    for (const spec of [
      'https://somewhere.invalid/package',
      '../../../../../outside',
      './%2e%2e',
      './asset.svg?raw#fragment'
    ]) {
      expect(() => resolveEdge(ID, spec)).toThrow(ID)
    }
  })

  it('links static side effects, namespace and renamed barrels while preserving local binding identity', () => {
    const compiled = compile(
      ID,
      `
      import type { OnlyTypes } from './types'
      import './styles.css'
      import { current as value } from './live'
      export { value as viaImport }
      const local = 4
      export { local, local as viaAlias }
      export { current as viaBarrel } from './live'
      export * as group from './other'
      export * from './star'
      export const { a, value: b } = { a: 1, value: 2 }
    `
    )
    expect(compiled.exports).toEqual([
      'a',
      'b',
      'group',
      'local',
      'viaAlias',
      'viaBarrel',
      'viaImport'
    ])
    expect(compiled.localBindings).toContainEqual({ local: 'local', exported: 'viaAlias' })
    expect(compiled.imports).toEqual(
      expect.arrayContaining([
        { spec: './styles.css', key: 'src/renderer/src/components/styles.css', names: [] },
        expect.objectContaining({
          spec: './live',
          reexport: true,
          bindings: [{ imported: 'current', exported: 'viaImport' }]
        }),
        expect.objectContaining({
          spec: './live',
          reexport: true,
          bindings: [{ imported: 'current', exported: 'viaBarrel' }]
        }),
        expect.objectContaining({
          spec: './other',
          reexport: true,
          bindings: [{ imported: '*', exported: 'group' }]
        }),
        expect.objectContaining({ spec: './star', reexport: true, names: ['*'] })
      ])
    )
    expect(compiled.imports.some(({ spec }) => spec === './types')).toBe(false)

    const live = { __esModule: true, current: 1 }
    const other = { __esModule: true, member: 'grouped' }
    const namespace = instantiate(ID, compiled, {
      './live': live,
      './other': other,
      './star': { deferred: 5 },
      './styles.css': {}
    })
    expect(namespace).toMatchObject({
      viaImport: 1,
      viaBarrel: 1,
      viaAlias: 4,
      a: 1,
      b: 2,
      group: other
    })
    live.current = 2
    expect(namespace.viaImport).toBe(2)
    expect(namespace.viaBarrel).toBe(2)
    const [, explicit, reexports, aliases] = JSON.parse(`[null${factoryLinkArguments(compiled)}]`)
    expect(explicit).not.toContain('deferred')
    expect(reexports).toContainEqual({ spec: './star', imported: '*', exported: '*' })
    expect(aliases).toContainEqual({ local: 'local', exported: 'viaAlias' })
    // A star must not snapshot keys while its cyclic peer is still initializing.
    expect(namespace).not.toHaveProperty('deferred')
  })

  it('re-evaluates a cold installed importer and restores its live barrel after detach', () => {
    const registry = createModuleRegistry()
    const dependency = ID.replace('fixture.ts', 'dependency.ts')
    const installed = installInstrumented(registry, dependency, `export const value = 'installed'`)
    installInstrumented(
      registry,
      ID,
      `
      import { value } from './dependency.ts'
      export { value as forwarded }
      export function read() { return value }
      `,
      { './dependency.ts': installed }
    )
    const view = registry.namespace(ID)
    const next = compile(dependency, `export const value = 'updated'`)
    const definition = factoryDefinition(
      next.imports,
      runInNewContext(`(${factorySource(dependency, next)})`),
      next.exports
    )
    const overlay = new Map([[dependency, { kind: next.kind, imports: next.imports }]])
    function publish(sources, definitions) {
      registry
        .stage(
          registry.plan(sources, definitions, []),
          () => ({}),
          () => {}
        )
        .commit()
    }
    publish(overlay, new Map([[dependency, definition]]))
    expect(view.forwarded).toBe('updated')
    expect(view.read()).toBe('updated')
    publish(new Map(), new Map())
    expect(view.forwarded).toBe('installed')
    expect(view.read()).toBe('installed')
  })

  it('upgrades named providers to a live full namespace for only the loaded selector', async () => {
    const registry = createModuleRegistry()
    const key = 'fixture-package'
    const first = { value: 'first', extra: 1, default: 'first default' }
    const second = { value: 'second' }
    function register(file, selector, target, namespace) {
      installInstrumented(
        registry,
        ID.replace('fixture.ts', file),
        `import { value } from '${selector}'; export function read() { return value }`,
        { [selector]: namespace },
        () => target
      )
    }
    register('first.ts', key, 'one', first)
    register('alternate.ts', `${key}/alternate`, 'one', first)
    const namespace = registry.namespace(key)
    expect(Object.keys(namespace)).toEqual(['value'])
    register('second.ts', key, 'two', second)
    expect(namespace.value).toBe('second')
    register('third.ts', key, 'one', first)
    expect(namespace.value).toBe('first')
    first.value = 'live'
    expect(namespace.value).toBe('live')

    installInstrumented(
      registry,
      ID,
      `export function open() { return import('${key}') }`,
      { [key]: first },
      () => 'one'
    )
    const importer = ID.replace('fixture.ts', 'patch.ts')
    const patch = compile(
      importer,
      `
      import fallback, * as dependency from '${key}'
      export function read() { return [fallback, dependency.extra] }
      `
    )
    const overlay = new Map([[importer, { kind: patch.kind, imports: patch.imports }]])
    const definition = factoryDefinition(
      patch.imports,
      runInNewContext(`(${factorySource(importer, patch)})`),
      patch.exports
    )
    const definitions = new Map([[importer, definition]])
    expect(registry.plan(overlay, definitions, [importer]).native.get(key)).toBe(importer)
    await registry.loadNative(key)
    registry
      .stage(
        registry.plan(overlay, definitions, [importer]),
        () => ({}),
        () => {}
      )
      .commit()
    expect(Object.keys(namespace)).toEqual(['default', 'extra', 'value'])
    expect(Object.keys(registry.namespace(`${key}/alternate`))).toEqual(['value'])
    expect(registry.namespace(importer).read()).toEqual(['first default', 1])
    first.default = 'live default'
    first.extra = 2
    expect(registry.namespace(importer).read()).toEqual(['live default', 2])
  })

  it('does not preinitialize lexical exports when an import closes an evaluation cycle', () => {
    const compiled = compile(
      ID,
      `
      import './cycle'
      export function hoisted() { return 'available' }
      export const later = void 0
    `
    )
    const factory = runInNewContext(`(${factorySource(ID, compiled)})`)
    const module = { exports: {} }
    factory(module, module.exports, () => {
      expect(module.exports.hoisted()).toBe('available')
      expect(Object.hasOwn(module.exports, 'later')).toBe(false)
    })
    expect(Object.hasOwn(module.exports, 'later')).toBe(true)
    expect(module.exports.later).toBeUndefined()
  })

  it('loads dependencies before executing source statements even when the imports occur later', () => {
    const compiled = compile(
      ID,
      `
      export const copied = imported
      import { value as imported } from './late'
      export function read() { return imported }
    `
    )
    const live = { value: 4 }
    const namespace = instantiate(ID, compiled, { './late': live })
    live.value = 5
    expect(namespace.copied).toBe(4)
    expect(namespace.read()).toBe(5)
  })

  it('uses the installed env and asset URL, and defers live lazy edges to the supplied loader', async () => {
    const compiled = compile(
      ID,
      `
      export const mode = import.meta.env.MODE
      export const hasDevFlag = import.meta.env.DEV
      export function open() {
        return import.meta.env.DEV ? import('dev-only-package') : import('./panel?variant=live')
      }
      export function icon() { return new URL('./icon.svg', import.meta.url).href }
      export const build = QUIRKY_BUILD_COMMIT
      export function shadow(QUIRKY_BUILD_COMMIT) { return QUIRKY_BUILD_COMMIT }
    `,
      { env: { MODE: 'e2e', DEV: false }, define: { QUIRKY_BUILD_COMMIT: '"installed-sha"' } }
    )
    expect(compiled.imports).toEqual([
      {
        spec: './panel?variant=live',
        key: 'src/renderer/src/components/panel?variant=live',
        names: ['*'],
        lazy: true
      },
      { spec: './icon.svg?url', key: 'src/renderer/src/components/icon.svg', names: ['default'] }
    ])
    const calls = []
    const namespace = instantiate(
      ID,
      compiled,
      { './icon.svg?url': { default: './local-assets/icon.svg' } },
      {
        lazy: async (spec) => {
          calls.push(spec)
          return { default: 'replacement' }
        }
      }
    )
    expect(calls).toEqual([])
    expect(namespace.mode).toBe('e2e')
    expect(namespace.hasDevFlag).toBe(false)
    expect(namespace.build).toBe('installed-sha')
    expect(namespace.shadow('local')).toBe('local')
    expect(namespace.icon()).toBe('file:///installed/out/renderer/local-assets/icon.svg')
    await expect(namespace.open()).resolves.toEqual({ default: 'replacement' })
    expect(calls).toEqual(['./panel?variant=live'])
  })

  it('keeps explicitly owned state separate from store singletons and validates declared capabilities', () => {
    const source = `
      export const localModuleLifecycle = {
        stateVersion: 1,
        decodeState(value) { return value },
        prepare(value) { return { actions: { read: () => value }, snapshot: () => value } }
      }
      export const localModuleRequires = ['runtime.write', 'runtime.read', 'runtime.write'] as const
    `
    const compiled = compile(ID, source)
    expect(compiled.kind).toBe('stateful')
    expect(compiled.requires).toEqual(['runtime.read', 'runtime.write'])
    expect(instantiate(ID, compiled).localModuleLifecycle.prepare(3).actions.read()).toBe(3)
    expect(
      compile('src/renderer/src/store/slices/terminal-quick-command-hosts.ts', source).kind
    ).toBe('root')
    expect(() => compile(ID, 'export const localModuleRequires = derive()')).toThrow(
      /literal array/
    )
  })

  it.each([
    ['export const result = await Promise.resolve(1)', /top-level await/],
    ['export const chunk = (name) => import(name)', /literal module specifier/],
    ['export const path = () => import.meta.dirname', /unsupported import.meta/],
    [
      'import { createContext as make } from "react"; export const Context = make(null)',
      /effectful module initialization/
    ],
    [
      'import { settings } from "./owner"; export const copy = Object.freeze(settings)',
      /effectful module initialization/
    ],
    [
      'const state = { get value() { window.addEventListener("change", () => {}) } }; export const read = state.value',
      /effectful module initialization/
    ],
    [
      'import { settings } from "./owner"; export const theme = settings.theme',
      /effectful module initialization/
    ],
    [
      'import { settings } from "./owner"; const alias = settings; export const theme = alias["theme"]',
      /effectful module initialization/
    ],
    [
      'import { settings } from "./owner"; export const copy = { ...settings }',
      /effectful module initialization/
    ],
    [
      'import { settings } from "./owner"; export const { theme } = settings',
      /effectful module initialization/
    ],
    [
      'export const start = () => new Worker(new URL("./view.worker.ts", import.meta.url), { type: "module" })',
      /native worker construction/
    ],
    [
      'export class Unsafe { static { globalThis.addEventListener("change", () => {}) } }',
      /effectful module initialization/
    ]
  ])('refuses to generate an executable factory for %s', (source, reason) => {
    expect(() => factorySource(ID, compile(ID, source))).toThrow(reason)
  })

  it('keeps plain local inert member reads, spreads and destructuring in the factory', () => {
    const compiled = compile(
      ID,
      `
      const config = { theme: 'dark', zoom: 1 }
      export const { zoom } = config
      export const theme = config.theme
      export const spread = { ...config }
      `
    )
    const namespace = instantiate(ID, compiled)
    expect(namespace.theme).toBe('dark')
    expect(namespace.zoom).toBe(1)
    expect(namespace.spread).toEqual({ theme: 'dark', zoom: 1 })
  })

  it('records the exact installed worker edge without turning the worker constructor into a factory', () => {
    const compiled = compile(
      ID,
      'export const worker = () => new Worker(new URL("./worker.ts", import.meta.url), { type: "module" })'
    )
    expect(compiled.kind).toBe('root')
    expect(compiled.imports).toEqual([
      {
        spec: './worker.ts?worker&url',
        key: 'src/renderer/src/components/worker.ts?worker&url',
        names: ['default']
      }
    ])
    const native = parseAst(instrument(ID, compiled))
    const imports = native.body.flatMap((node) =>
      node.type === 'ImportDeclaration' ? [node.source.value] : []
    )
    expect(imports).not.toContain('./worker.ts?worker&url')
  })

  it('keeps awaited loads native but protects initialization paths in the graph', () => {
    const compiled = compile(
      ID,
      `
      const indirect = () => import('./indirect')
      export const value = await import('./dependency')
      export const callback = await indirect()
    `
    )
    expect(compiled.imports).toEqual([
      { spec: './indirect', key: 'src/renderer/src/components/indirect', names: ['*'] },
      { spec: './dependency', key: 'src/renderer/src/components/dependency', names: ['*'] }
    ])
    const native = parseAst(instrument(ID, compiled))
    const imports = native.body.flatMap((node) =>
      node.type === 'ImportDeclaration' ? [node.source.value] : []
    )
    expect(imports).not.toContain('./dependency')
    expect(imports).not.toContain('./indirect')
    const init = native.body.find((node) => node.type === 'ExportNamedDeclaration').declaration
      .declarations[0].init
    expect(init).toMatchObject({
      type: 'AwaitExpression',
      argument: { type: 'ImportExpression', source: { value: './dependency' } }
    })
  })

  it('emits one compiler-local refresh identity across compatible React edits and keeps hook changes visible', () => {
    function signatureFor(hook, message) {
      const compiled = compile(
        JSX_ID,
        `
        import { useState, useMemo } from 'react'
        export function Fixture() {
          const value = ${hook}
          return <button>{value}{${JSON.stringify(message)}}</button>
        }
      `
      )
      expect(compiled.kind).toBe('component')
      const signatures = []
      const families = []
      instantiate(
        JSX_ID,
        compiled,
        { react: {}, 'react/jsx-dev-runtime': {} },
        {
          register: (_type, key) => families.push(key),
          signature: () => (_type, signature) => signatures.push(signature)
        }
      )
      return { signatures, families }
    }
    const installed = signatureFor('useState(0)[0]', 'old')
    const patched = signatureFor('useState(0)[0]', 'new')
    const incompatible = signatureFor('useMemo(() => 0, [])', 'new')
    expect(installed.families).toEqual(['Fixture'])
    expect(patched).toEqual(installed)
    expect(incompatible.signatures).not.toEqual(installed.signatures)
  })

  it.each(["export const LABEL = 'not a component'", "export * from './unbounded-barrel'"])(
    'does not stop invalidation when a React module also has %s',
    (otherExport) => {
      const compiled = compile(
        JSX_ID,
        `export function Fixture() { return <button /> }\n${otherExport}`
      )
      expect(compiled.kind).toBe('helper')
    }
  )

  it('uses the pinned React compiler for actual opt-in directives, not ordinary string values', () => {
    const compiled = compile(
      JSX_ID,
      `
      export function Fixture({ label }: { label: string }) {
        'use memo'
        return <button>{label}</button>
      }
    `
    )
    expect(compiled.annotated).toBe(true)
    expect(compiled.imports).toContainEqual(
      expect.objectContaining({ key: 'react/compiler-runtime' })
    )
    expect(compile(ID, 'export const label = "use memo"').annotated).toBe(false)
  })
})
