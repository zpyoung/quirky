import { expect, it } from 'vitest'
import { extractModule } from '../extraction/extract-module'
import { moduleContract } from '../extraction/module-contract'
import { sourceLanguage } from '../extraction/source-language'
import { isConfigurationPath, readConfigurationFile } from './configuration-file'
import { linkModule } from './module-linker'
import { moduleLinksSchema } from './module-links'
import { ModuleResolver } from './module-resolver'
import { typeScriptProject } from './typescript-project'

function linked(files: Record<string, string>, path: string, within: string | null = null) {
  const factsOf = (at: string) => extractModule(files[at]!, sourceLanguage(at)!)
  const paths = Object.keys(files)
  const resolver = new ModuleResolver(
    new Set(paths),
    new Map(
      paths.filter(isConfigurationPath).map((at) => [at, readConfigurationFile(at, files[at]!)])
    ),
    within
  )
  const { links, consulted } = linkModule(path, factsOf(path), {
    contract: (at) => moduleContract(factsOf(at)),
    resolve: (importer, specifier) => resolver.from(importer)(specifier)
  })
  moduleLinksSchema.parse(links)
  const at = (index: number) => {
    const target = links.targets[index]!
    return target.to === 'symbol' ? `${target.path}:${target.symbol} ${target.certainty}` : target
  }
  return {
    calls: links.calls.map(({ target }) => at(target)),
    passes: links.calls.map(({ passes }) => passes.map(at)),
    imports: links.imports.map(at),
    exports: links.exports.map(at),
    consulted
  }
}

it('follows aliases and re-exports to the declaration', () => {
  const files = {
    'disk.ts': 'export function load() {}\nexport default class Disk { static open() {} }',
    'api.ts': `import Disk, { load } from './disk'
      const read = load
      export { read as fetch, Disk }
      export const tools = { load, open: Disk.open }`,
    'index.ts': "export * from './api'\nexport * as disk from './disk'",
    'main.ts': `import { fetch, tools, disk } from './index'
      fetch(); tools.load(); tools.open(); disk.load(); new disk.default()
      retry(fetch)`
  }
  const { calls, passes, consulted } = linked(files, 'main.ts')
  expect(calls).toEqual([
    'disk.ts:load exact',
    'disk.ts:load exact',
    'disk.ts:Disk.open exact',
    'disk.ts:load exact',
    'disk.ts:Disk exact',
    { to: 'global', members: ['retry'] }
  ])
  expect(passes.at(-1)).toEqual(['disk.ts:load exact'])
  expect(consulted).toEqual(['api.ts', 'disk.ts', 'index.ts'])
})

it('labels every target that code can change or that no file defines', () => {
  const files = {
    'base.ts': `export class Base { save() {} static make() {} }
      export let hook = () => {}
      export function setHook(next) { hook = next }`,
    'left.ts': 'export const pick = () => 1',
    'right.ts': 'export const pick = () => 2',
    'both.ts': "export * from './left'\nexport * from './right'",
    'broken.ts': 'export function (',
    'loop.ts': "export { ring } from './pool'",
    'pool.ts': "export { ring } from './loop'",
    'main.ts': `import { join } from 'node:path'
      import { Base, hook, gone } from './base'
      import { pick } from './both'
      import { x } from './broken'
      import { y } from './nowhere'
      import { ring } from './loop'
      class Store extends Base {
        get items() { return () => {} }
        run(name) {
          this.save(); super.save(); this.items(); this[name](); name.go()
        }
      }
      Base.make(); hook(); gone(); pick(); x(); y(); ring(); join()`
  }
  expect(linked(files, 'main.ts').calls).toEqual([
    'base.ts:Base.save overridable',
    'base.ts:Base.save exact',
    { to: 'dynamic', reason: 'accessor_value', members: [] },
    { to: 'dynamic', reason: 'computed_member', members: [] },
    { to: 'dynamic', reason: 'local_value', members: ['go'] },
    'base.ts:Base.make exact',
    'base.ts:hook reassigned',
    { to: 'unresolved', reason: 'export_not_found', members: ['gone'] },
    {
      to: 'ambiguous',
      candidates: [
        { path: 'left.ts', symbol: 'pick' },
        { path: 'right.ts', symbol: 'pick' }
      ],
      complete: true
    },
    { to: 'unresolved', reason: 'unindexed_module', members: ['x'] },
    { to: 'unresolved', reason: 'module_not_found', members: ['y'] },
    { to: 'unresolved', reason: 'cycle', members: ['ring'] },
    { to: 'external', specifier: 'node:path', members: ['join'] }
  ])
})

it('treats a value, its type and its namespace as one export', () => {
  const files = {
    'shape.ts': `export interface Shape { size: number }
      export interface Shape { color: string }
      export function draw() {}
      export namespace draw { export function fast() {} }
      export type draw = string`,
    'main.ts': "import { draw } from './shape'\ndraw(); draw.fast()"
  }
  expect(linked(files, 'shape.ts').exports).toEqual([
    'shape.ts:Shape exact',
    'shape.ts:Shape exact',
    'shape.ts:draw exact',
    'shape.ts:draw exact',
    'shape.ts:draw exact'
  ])
  expect(linked(files, 'main.ts').calls).toEqual([
    'shape.ts:draw exact',
    'shape.ts:draw#2.fast exact'
  ])
})

it('reads default and named imports from CommonJS', () => {
  const files = {
    'whole.cjs': 'function start() {}\nstart.now = 1\nmodule.exports = { start }',
    'parts.cjs': 'exports.stop = function () {}',
    'main.ts': `import whole, { start } from './whole.cjs'
      import parts, { stop } from './parts.cjs'
      whole.start(); start(); parts.stop(); stop()`
  }
  expect(linked(files, 'main.ts').calls).toEqual([
    'whole.cjs:start exact',
    'whole.cjs:start exact',
    'parts.cjs:exports.stop exact',
    'parts.cjs:exports.stop exact'
  ])
})

it('resolves paths, project references, package imports and workspace packages', () => {
  const main = `import '@/tool'
    import '#log'
    import '@acme/kit'
    import '@acme/kit/deep'
    import './view.js'
    import './folder'
    import './style.css'
    import 'react'`
  const files = {
    'tsconfig.json': `{ // The root leaves its files to other projects.
      "files": [], "references": [{ "path": "./tsconfig.app.json" }], }`,
    'tsconfig.app.json': '{ "extends": "./config/tsconfig.base", "include": ["src/**/*"] }',
    'config/tsconfig.base.json': '{ "compilerOptions": { "paths": { "@/*": ["../src/lib/*"] } } }',
    'package.json': '{ "imports": { "#log": { "node": "./src/log.ts" } } }',
    'packages/kit/package.json': `{ "name": "@acme/kit",
      "exports": { ".": "./src/main.ts", "./*": { "import": "./src/*.ts" } } }`,
    'packages/kit/src/main.ts': '',
    'packages/kit/src/deep.ts': '',
    'src/lib/tool.ts': '',
    'src/log.ts': '',
    'src/view.tsx': '',
    'src/folder/index.ts': '',
    'src/style.css': '',
    'src/main.ts': main
  }
  const inside = (path: string) => ({ to: 'module', path })
  expect(linked(files, 'src/main.ts').imports).toEqual([
    inside('src/lib/tool.ts'),
    inside('src/log.ts'),
    inside('packages/kit/src/main.ts'),
    inside('packages/kit/src/deep.ts'),
    inside('src/view.tsx'),
    inside('src/folder/index.ts'),
    { to: 'file', path: 'src/style.css' },
    { to: 'external', specifier: 'react', members: [] }
  ])
})

it('calls a file outside the indexed folder external and one missing inside it unresolved', () => {
  const files = { 'src/app/main.ts': "import '../shared'\nimport './gone'" }
  expect(linked(files, 'src/app/main.ts', 'src/app').imports).toEqual([
    { to: 'external', specifier: '../shared', members: [] },
    { to: 'unresolved', reason: 'module_not_found', members: [] }
  ])
})

it.each([
  ['src/**/*', 'src/a/b.ts', true],
  ['src/*', 'src/a/b.ts', false],
  ['src', 'src/a/b.ts', true],
  ['src/**/*.ts', 'src/b.ts', true],
  ['src/**/*.ts', 'src/b.tsx', false],
  ['**/a/**', 'src/a/b.ts', true],
  [`${'*a'.repeat(40)}b`, 'a'.repeat(200), false]
])('matches %s against %s as TypeScript does', (include, path, expected) => {
  const file = readConfigurationFile('tsconfig.json', JSON.stringify({ include: [include] }))
  const project = typeScriptProject('tsconfig.json', new Map([['tsconfig.json', file]]))
  expect(project.covers(path)).toBe(expected)
})
