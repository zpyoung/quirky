import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { build } from 'vite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { planGraph } from '../../src/main/local-modules/graph-plan'
import {
  LOCAL_MODULE_FONT_WORKER_ID,
  LOCAL_MODULE_ORIGIN,
  LocalModuleGraphSchema
} from '../../src/shared/local-modules/artifacts'
import { LOCAL_MODULE_SERVICE_MODULE_IDS } from '../../src/shared/local-modules/services'
import {
  bootstrapScript,
  desktopCompanionHtml,
  nativeLoaderScript,
  skipModuleCompanion
} from '../module-lab/build.mjs'
import { createLocalModuleCompiler } from '../module-lab/compiler.mjs'
import { createLocalModulePlugins } from '../module-lab/lab.config.mjs'
import { createModuleRegistry, factoryDefinition } from '../module-lab/module-registry.js'

let fixture

afterEach(() => {
  vi.unstubAllEnvs()
  if (fixture) {
    rmSync(fixture, { force: true, recursive: true })
    fixture = undefined
  }
})

function file(path, contents) {
  const destination = join(fixture, path)
  mkdirSync(dirname(destination), { recursive: true })
  writeFileSync(destination, contents)
  return destination
}

function entry(name, body) {
  file(`src/renderer/src/${name}.ts`, body)
  return file(
    `src/renderer/${name}.html`,
    `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="img-src 'self'" /></head><body><script type="module" src="/src/${name}.ts"></script></body></html>`
  )
}

function getHtmlAsset(output, name) {
  return String(output.get(`${name}.html`).source)
}

function getScript(html) {
  return html.match(/<script\s+type="module"[^>]*\bsrc="\.\/([^"]+)"/)[1]
}

async function buildCompanion(input, companion, extraPlugins = []) {
  const result = await build({
    configFile: false,
    root: join(fixture, 'src/renderer'),
    base: './',
    logLevel: 'silent',
    plugins: [...companion.plugins, ...extraPlugins],
    worker: { format: 'es', plugins: () => [companion.workerPlugin()] },
    build: {
      target: 'es2022',
      write: false,
      assetsDir: 'local-assets',
      assetsInlineLimit: 0,
      minify: 'oxc',
      cssMinify: false,
      rolldownOptions: { input, output: { strictExecutionOrder: true } }
    }
  })
  const output = new Map(result.output.map((item) => [item.fileName, item]))
  const graph = LocalModuleGraphSchema.parse(JSON.parse(String(output.get('graph.json').source)))
  return { output, graph }
}

describe('installed local module companion', () => {
  it('keeps lazy exports, styles and workers reachable without giving one desktop entry another root', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    fixture = mkdtempSync(join(tmpdir(), 'quirky-companion-'))
    const index = entry(
      'index',
      `
      import './main.css'
      import icon from '../../../resources/fixture.svg?url'
      import * as palette from 'virtual:fixture-package'
      import { value } from './barrel'
      import config from './settings.json'
      import { alpha } from './settings.json'
      import { card } from './card.module.css'
      import notes from './notes.txt?raw'
      import mark from '../../../resources/fixture.svg?inline'
      console.log(icon, palette, value, config, alpha, card, notes, mark)
      globalThis.openPanel = () => import('./panel')
      globalThis.makeWorker = () => new Worker(new URL('./preview.worker.ts', import.meta.url), { type: 'module' })
      if (import.meta.env.DEV) { void import('./dev-only') }
    `
    )
    const popout = entry('popout', `console.log('popout')`)
    const space = entry('space', `console.log('space')`)
    entry('web-index', `console.log('not a companion entry')`)
    file('src/renderer/src/barrel.ts', `export * from './helper'`)
    file(
      'src/renderer/src/helper.ts',
      `const hidden = 4; export const value = hidden; export const unusedExport = 5`
    )
    file('src/renderer/src/settings.json', `{"alpha":1,"not-ident":2,"class":3}`)
    file('src/renderer/src/card.module.css', `.card { display: grid; }`)
    file('src/renderer/src/notes.txt', 'plain notes')
    file('src/renderer/src/panel.ts', `export const panel = 'lazy'`)
    file('src/renderer/src/dev-only.ts', `console.log('development-only side effect')`)
    file(
      'src/renderer/src/main.css',
      `@import './nested.css'; .main { background: url('./background.svg'); }`
    )
    file('src/renderer/src/nested.css', `.nested { display: grid; }`)
    file(
      'src/renderer/src/background.svg',
      `<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>`
    )
    file(
      'resources/fixture.svg',
      `<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><path d="M 0 0 L 8 8"/></svg>`
    )
    file(
      'src/renderer/src/preview.worker.ts',
      `import { result } from './worker-helper'; self.postMessage(result())`
    )
    file(
      'src/renderer/src/worker-helper.ts',
      `export function result() { return self.navigator.hardwareConcurrency }`
    )
    for (const id of LOCAL_MODULE_SERVICE_MODULE_IDS) {
      file(id, `export function run(input: string) { return input }`)
    }
    const companion = createLocalModulePlugins(fixture, {
      backendWorkers: [...LOCAL_MODULE_SERVICE_MODULE_IDS]
    })
    const { output, graph } = await buildCompanion({ index, popout, space }, companion, [
      {
        name: 'fixture-package',
        resolveId(id) {
          return id === 'virtual:fixture-package' ? '\0virtual:fixture-package' : undefined
        },
        load(id) {
          if (id === '\0virtual:fixture-package') {
            return `export default 'palette'; export const red = 1; export const blue = 2`
          }
        }
      }
    ])
    expect(graph.boot).toBeUndefined()
    expect(output.has('local-assets/quirky-boot-factories.js')).toBe(false)
    expect(graph.packages['virtual:fixture-package']).toEqual(['blue', 'default', 'red'])
    expect(graph.modules['src/renderer/src/barrel.ts'].exports).toEqual([])
    expect(graph.modules['src/renderer/src/barrel.ts'].imports).toEqual([
      expect.objectContaining({ key: 'src/renderer/src/helper.ts', reexport: true })
    ])
    expect(graph.modules['src/renderer/src/helper.ts'].exports).toEqual(['unusedExport', 'value'])
    expect(graph.modules['src/renderer/src/dev-only.ts']).toBeUndefined()
    expect(graph.modules['src/renderer/src/web-index.ts']).toBeUndefined()
    expect(graph.modules['src/renderer/src/main.css'].imports).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: 'src/renderer/src/nested.css' }),
        expect.objectContaining({ key: 'src/renderer/src/background.svg' })
      ])
    )
    expect(graph.modules['resources/fixture.svg?url']).toBeUndefined()
    expect(graph.modules['src/renderer/src/preview.worker.ts?worker&url'].kind).toBe('root')
    expect(graph.modules['src/renderer/src/worker-helper.ts'].kind).toBe('root')
    expect(graph.modules['src/renderer/src/settings.json']).toMatchObject({
      kind: 'helper',
      exports: ['alpha', 'default']
    })
    expect(graph.modules['src/renderer/src/card.module.css']).toMatchObject({
      kind: 'helper',
      exports: ['card', 'default']
    })
    expect(graph.modules['src/renderer/src/notes.txt?raw']).toMatchObject({
      kind: 'helper',
      exports: ['default']
    })
    expect(graph.modules['resources/fixture.svg?inline']).toMatchObject({
      kind: 'helper',
      exports: ['default']
    })
    expect(graph.modules[LOCAL_MODULE_FONT_WORKER_ID]).toMatchObject({
      kind: 'worker',
      exports: ['run']
    })
    expect(graph.modules[LOCAL_MODULE_FONT_WORKER_ID].chunk).toBeUndefined()
    for (const id of LOCAL_MODULE_SERVICE_MODULE_IDS) {
      expect(graph.modules[id]).toMatchObject({ kind: 'worker', exports: ['run'] })
    }

    const indexHtml = getHtmlAsset(output, 'index')
    const html = desktopCompanionHtml(indexHtml, 'local-assets/index-loaders.js')
    expect(html).toContain(`img-src 'self' ${LOCAL_MODULE_ORIGIN}`)
    expect(html.indexOf('local-assets/runtime.js')).toBeLessThan(html.indexOf('type="module"'))
    const roots = new Set(
      ['index', 'popout', 'space'].map((name) => getScript(getHtmlAsset(output, name)))
    )
    const loaders = new Map()
    const providers = new Map()
    runInNewContext(nativeLoaderScript(getScript(indexHtml), output, roots, graph.modules), {
      document: { baseURI: 'file:///installed/out/renderer/local-index.html' },
      URL,
      __quirkyLocalModules: {
        provideLoader: (id, load) => loaders.set(id, load),
        provide: (id, load) => providers.set(id, load)
      }
    })
    expect(loaders.has('src/renderer/src/panel.ts')).toBe(true)
    expect(loaders.has('src/renderer/src/popout.ts')).toBe(false)
    expect(loaders.has('src/renderer/src/space.ts')).toBe(false)
    expect(loaders.has('src/renderer/src/preview.worker.ts')).toBe(false)
    const icon = graph.modules['resources/fixture.svg']
    expect(providers.get(icon.id)().default).toBe(`file:///installed/out/renderer/${icon.chunk}`)
  })

  it('links flattened package and local barrels without widening selectors or accepting an incompatible rollback', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    fixture = mkdtempSync(join(tmpdir(), 'quirky-companion-barrels-'))
    const prefix = 'src/renderer/src/'
    const consumer = `${prefix}consumer.ts`
    const barrel = `${prefix}barrel.ts`
    const jsLeaf = `${prefix}source.mjs`
    const tsLeaf = `${prefix}source.ts`
    const selector = 'fixture-exports'
    const subpath = `${selector}/subpath.mjs`
    const namespace = `${selector}/namespace.mjs`
    const lazy = `${selector}/lazy.mjs`
    const packageDir = `node_modules/${selector}`
    file(
      `${packageDir}/package.json`,
      JSON.stringify({
        name: selector,
        type: 'module',
        sideEffects: false,
        exports: {
          '.': './index.mjs',
          './subpath.mjs': './index.mjs',
          './namespace.mjs': './namespace.mjs',
          './lazy.mjs': './lazy.mjs'
        }
      })
    )
    file(`${packageDir}/index.mjs`, `export { default, member, unused } from './leaf.mjs'`)
    file(
      `${packageDir}/leaf.mjs`,
      `export default 'default'; export const member = 'present'; export const unused = 'unused'`
    )
    file(`${packageDir}/namespace.mjs`, `export * from './left.mjs'; export * from './right.mjs'`)
    file(`${packageDir}/left.mjs`, `export * from './values.mjs'; export const clash = 'left'`)
    file(
      `${packageDir}/right.mjs`,
      `import { shared as local } from './values.mjs'; export { local as shared }; export const clash = 'right'`
    )
    file(
      `${packageDir}/values.mjs`,
      `export default 'not forwarded'; export const shared = 'same binding'; export const unique = 1`
    )
    file(`${packageDir}/lazy.mjs`, `export { member as lazyMember } from './leaf.mjs'`)
    file(jsLeaf, `export const live = 'installed'`)
    file(tsLeaf, `export const typed = 'TypeScript'`)
    file(barrel, `export * from './source'; export { typed } from './source.js'`)
    const baseline = `
      export { live, typed } from './barrel'
      export { member } from '${selector}'
      export { default as explicitDefault } from '${subpath}'
      export * as namespace from '${namespace}'
    `
    file(consumer, baseline)
    const index = entry(
      'index',
      `globalThis.openConsumer = () => import('./consumer')
      globalThis.openPackage = () => import('${lazy}')`
    )
    const { graph } = await buildCompanion({ index }, createLocalModulePlugins(fixture))

    expect(graph.packages).toEqual({
      [selector]: ['member'],
      [lazy]: ['lazyMember'],
      [namespace]: ['shared', 'unique'],
      [subpath]: ['default']
    })
    expect(graph.modules[barrel].imports).toMatchObject([
      { spec: './source', key: jsLeaf, reexport: true },
      { spec: './source.js', key: tsLeaf, reexport: true }
    ])
    expect(graph.modules[consumer].imports).toMatchObject([
      { key: barrel, reexport: true },
      { key: selector, reexport: true },
      { key: subpath, reexport: true },
      { key: namespace, reexport: true }
    ])

    const compile = createLocalModuleCompiler(graph, { designCss: '', env: {}, define: {} })
    const compileBinding = async (bindingId, id, source, sequence = 1) => {
      const result = await compile({
        bindingId,
        epoch: 1,
        sequence,
        baseRevision: 0,
        sources: { [id]: source }
      })
      if (!result.ok) {
        throw new Error(result.error)
      }
      return result.build
    }
    const plan = (...builds) =>
      planGraph(graph, new Map(builds.map((build) => [build.bindingId, build])))
    const edit = await compileBinding(
      'consumer',
      consumer,
      `${baseline}\nexport { newExport } from './barrel'`
    )
    const prior = await compileBinding('leaf', jsLeaf, `export const live = 'prior'`)
    const next = await compileBinding(
      'leaf',
      jsLeaf,
      `export const live = 'updated'; export const newExport = 'added'`,
      2
    )
    expect(plan(edit, next).modules.find(({ id }) => id === consumer)?.imports).toContainEqual(
      expect.objectContaining({ key: barrel, names: ['newExport'] })
    )
    expect(() => plan(edit, prior)).toThrow('does not provide runtime export "newExport"')
    expect(plan(prior).modules).toEqual(prior.modules)
    const wrongExtension = await compileBinding(
      'consumer',
      consumer,
      `export { newExport } from './source.js'`
    )
    expect(() => plan(wrongExtension, next)).toThrow(
      `${tsLeaf} does not provide runtime export "newExport"`
    )

    for (const [spec, name, error] of [
      [selector, 'unused', 'does not provide runtime export "unused"'],
      [subpath, 'member', 'does not provide runtime export "member"'],
      [`${selector}/subpath`, 'default', 'exact package selector'],
      [namespace, 'clash', 'does not provide runtime export "clash"']
    ]) {
      const invalid = await compileBinding(
        'consumer',
        consumer,
        `export { ${name} as probe } from '${spec}'`
      )
      expect(() => plan(invalid)).toThrow(error)
    }
  })

  it('keeps compiler and Refresh identities when a minified installed component relinks', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    fixture = mkdtempSync(join(tmpdir(), 'quirky-companion-minified-'))
    const component = 'src/renderer/src/Fixture.tsx'
    const label = 'src/renderer/src/label.ts'
    const values = 'src/renderer/src/values.ts'
    file(label, `export default 'installed'`)
    file(values, `export let value = 1; export function advance() { value++ }`)
    file(
      component,
      `
      import label from './label'
      import * as values from './values'
      export function Fixture({ suffix }: { suffix: string }) {
        'use memo'
        return <button>{label + ':' + values.value + suffix}</button>
      }
    `
    )
    file(
      'node_modules/react/package.json',
      JSON.stringify({
        type: 'module',
        exports: {
          './compiler-runtime': './compiler-runtime.js',
          './jsx-dev-runtime': './jsx-dev-runtime.js'
        }
      })
    )
    file(
      'node_modules/react/compiler-runtime.js',
      `export function c(size) { return Array(size).fill(Symbol.for('react.memo_cache_sentinel')) }`
    )
    file(
      'node_modules/react/jsx-dev-runtime.js',
      `export const jsxDEV = (type, props) => ({ type, props })`
    )
    const index = entry(
      'index',
      `import { Fixture } from './Fixture'; globalThis.installed = Fixture`
    )
    const { output, graph } = await buildCompanion({ index }, createLocalModulePlugins(fixture))
    expect(graph.modules[component]).toMatchObject({ kind: 'component', compilerOutput: true })
    expect(graph.packages['react/compiler-runtime']).toEqual(['c'])

    const registry = createModuleRegistry()
    const families = new Map()
    const script = getScript(getHtmlAsset(output, 'index'))
    const context = {
      document: { createElement: () => ({ relList: { supports: () => true } }) },
      __quirkyLocalModules: {
        ...registry,
        register: (type, key) => families.set(key, type)
      }
    }
    runInNewContext(output.get(script).code, context, { filename: script })
    const family = `${component} Fixture`
    expect(families.get(family)).toBe(context.installed)
    const props = { suffix: '!' }
    expect(context.installed(props).props.children).toBe('installed:1!')

    registry.namespace(values).advance()
    const overlay = new Map([[label, { kind: 'helper', imports: [] }]])
    const definition = factoryDefinition(
      [],
      (_module, exports) => {
        exports.default = 'edited'
      },
      ['default']
    )
    registry
      .stage(
        registry.plan(overlay, new Map([[label, definition]]), []),
        (id) => ({ register: (type, key) => families.set(`${id} ${key}`, type) }),
        () => {}
      )
      .commit()
    const edited = registry.namespace(component).Fixture
    expect(edited).not.toBe(context.installed)
    expect(families.get(family)).toBe(edited)
    expect(edited(props).props.children).toBe('edited:2!')
    registry.namespace(values).advance()
    expect(edited(props).props.children).toBe('edited:3!')
  })

  it('ships boot factories for the roots a window boot can evaluate and none for native-only ones', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    fixture = mkdtempSync(join(tmpdir(), 'quirky-companion-boot-'))
    const prefix = 'src/renderer/src/'
    const index = entry(
      'index',
      `import { helper } from './helper'
      import { effect } from './effect'
      import { waits } from './waits'
      console.log(helper, effect, waits)`
    )
    file(`${prefix}helper.ts`, `export const helper = 1`)
    file(
      `${prefix}effect.ts`,
      `import { helper } from './helper'
      window.addEventListener('resize', () => {})
      export const effect = helper`
    )
    file(
      `${prefix}waits.ts`,
      `import { shared } from './shared-effect'
      await Promise.resolve()
      export const waits = shared`
    )
    file(
      `${prefix}shared-effect.ts`,
      `window.addEventListener('focus', () => {})
      export const shared = 1`
    )
    const companion = createLocalModulePlugins(fixture, { bootEntries: [`${prefix}index.ts`] })
    const { output, graph } = await buildCompanion({ index }, companion)
    const threaded = await buildCompanion(
      { index },
      createLocalModulePlugins(fixture, {
        bootEntries: [`${prefix}index.ts`],
        compileOnThreads: true
      })
    )
    const contents = (files) =>
      [...files].map(([name, item]) => [name, String(item.code ?? item.source)]).sort()
    expect(contents(threaded.output)).toEqual(contents(output))

    expect(graph.boot).toBe(true)
    expect(graph.modules[`${prefix}effect.ts`]).toMatchObject({ kind: 'root', bootFactory: true })
    expect(graph.modules[`${prefix}index.ts`]).toMatchObject({ kind: 'root', bootFactory: true })
    expect(graph.modules[`${prefix}waits.ts`]).toMatchObject({ kind: 'root' })
    expect(graph.modules[`${prefix}waits.ts`].bootFactory).toBeUndefined()
    // the native-only module imports this one, so its installed copy would never see an overlay
    expect(graph.modules[`${prefix}shared-effect.ts`].bootFactory).toBeUndefined()
    const compiler = createLocalModuleCompiler(graph, { designCss: '', env: {}, define: {} })
    const reply = await compiler({
      bindingId: 'fixture',
      epoch: 0,
      sequence: 1,
      baseRevision: 0,
      sources: { [`${prefix}helper.ts`]: `export const helper = 2; throw new Error('bad startup')` }
    })
    expect(reply).toMatchObject({ ok: true, build: { modules: [{ kind: 'root' }] } })

    const factories = String(output.get('local-assets/quirky-boot-factories.js').source)
    expect(factories).toContain(`bootFactory("${prefix}effect.ts","root"`)
    expect(factories).toContain(`bootFactory("${prefix}helper.ts","helper"`)
    expect(factories).toContain(`bootNative("${prefix}waits.ts"`)
    expect(factories).not.toContain(`bootFactory("${prefix}waits.ts"`)
    const providers = [...output.values()].find(
      (item) => item.type === 'chunk' && item.moduleIds.includes('\0virtual:quirky-boot-providers')
    )
    expect(providers).toBeDefined()

    const html = desktopCompanionHtml(
      getHtmlAsset(output, 'index'),
      'local-assets/index-loaders.js',
      'local-assets/index-boot.js'
    )
    const native = getScript(getHtmlAsset(output, 'index'))
    expect(html).toContain('src="./local-assets/index-boot.js"')
    expect(html).not.toContain(`src="./${native}"`)
    const script = bootstrapScript({
      entry: 'index',
      module: `${prefix}index.ts`,
      native,
      providers: providers.fileName,
      factories: 'local-assets/quirky-boot-factories.js',
      styles: ['local-assets/theme.css']
    })
    let stylesheet
    const document = 'file:///out/renderer/local-index.html'
    const runtime = {
      bootstrap: ({ styles }) => {
        stylesheet = new URL(styles[0], document).href
      }
    }
    await runInNewContext(`(async()=>{${script}})()`, { __quirkyLocalModules: runtime })
    expect(stylesheet).toBe('file:///out/renderer/local-assets/theme.css')
    expect(script).toContain(`import("./${native.slice('local-assets/'.length)}")`)
    expect(script).toContain('import("./quirky-boot-factories.js")')
    expect(script).toContain(`"module":"${prefix}index.ts"`)
  })

  it('rejects a cross-entry dependency instead of registering a loader for another root', () => {
    const index = 'local-assets/index.js'
    const space = 'local-assets/space.js'
    const output = new Map([[index, { type: 'chunk', imports: [], dynamicImports: [space] }]])
    expect(() => nativeLoaderScript(index, output, new Set([index, space]), {})).toThrow(
      'another root'
    )
  })

  it('only omits the companion for an explicit unsigned CI stock control', () => {
    expect(skipModuleCompanion({ CI: 'true', QUIRKY_SKIP_MODULE_COMPANION: 'true' })).toBe(false)
    expect(skipModuleCompanion({ GITHUB_ACTIONS: 'true' })).toBe(false)
    expect(skipModuleCompanion({ CI: 'true', QUIRKY_SKIP_MODULE_COMPANION: '1' })).toBe(true)
    expect(() => skipModuleCompanion({ QUIRKY_SKIP_MODULE_COMPANION: '1' })).toThrow('CI stock')
    expect(() =>
      skipModuleCompanion({
        CI: 'true',
        QUIRKY_SKIP_MODULE_COMPANION: '1',
        QUIRKY_MAC_RELEASE: '1'
      })
    ).toThrow('requires the local module companion')
  })
})
