import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  LOCAL_MODULE_ABI,
  LOCAL_MODULE_FONT_WORKER_ID as fontWorker
} from '../../src/shared/local-modules/artifacts'
import { LOCAL_MODULE_GIT_STATUS_PARSE_WORKER_ID as gitStatusWorker } from '../../src/shared/local-modules/services'
import { createLocalModuleCompiler } from '../module-lab/compiler.mjs'

const dir = 'src/renderer/src/local-modules-fixture/'
const title = `${dir}title.tsx`
const root = 'src/renderer/src/store/index.ts'
const version = { bindingId: 'fixture', epoch: 2, sequence: 1, baseRevision: 4 }

function createCompiler(modules = {}, designCss = '') {
  const compile = createLocalModuleCompiler(
    { abi: LOCAL_MODULE_ABI, modules, packages: {} },
    { designCss, env: {}, define: {} }
  )
  return (sources, sequence = version.sequence) => compile({ ...version, sequence, sources })
}

function hash(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function compiledModules(reply) {
  if (!reply.ok) {
    throw new Error(reply.error)
  }
  return new Map(reply.build.modules.map((entry) => [entry.id, entry]))
}

function expectFailure(reply, diagnostic) {
  expect(reply).toEqual({ ok: false, error: expect.stringMatching(diagnostic) })
}

describe('local module compiler', () => {
  it('rejects messages that try to name files outside the approved input map', async () => {
    const compile = createLocalModuleCompiler(
      { abi: LOCAL_MODULE_ABI, modules: {}, packages: {} },
      { designCss: '', env: {}, define: {} }
    )
    expectFailure(
      await compile({ ...version, sources: {}, root: '/tmp/checkout' }),
      /Invalid local module build/
    )
    expectFailure(
      await compile({ ...version, sources: { '../outside.ts': 'export const x = 1' } }),
      /Unsafe local module ID|Invalid key/
    )
    expectFailure(
      await compile({ ...version, sources: { [`${dir}node_modules/payload.ts`]: '' } }),
      /approved first-party source/
    )
  })

  it('rejects noncanonical encodings instead of hashing different source bytes', async () => {
    const compile = createCompiler()
    expectFailure(await compile({ [`${dir}icon.png`]: 'AB==' }), /canonical base64/)
    expectFailure(await compile({ [title]: '\ud800' }), /UTF-8 source/)
  })

  it('returns no partial result on a syntax error and can compile the corrected save', async () => {
    const compile = createCompiler()
    const other = `${dir}helper.ts`
    const sources = {
      [other]: 'export function label() { return "unchanged" }',
      [title]: 'export function Title( {'
    }
    expectFailure(await compile(sources), /title\.tsx:/)
    const corrected = 'export function Title() { return <h2>fixed</h2> }'
    const modules = compiledModules(await compile({ ...sources, [title]: corrected }, 2))
    expect(modules.get(other)?.exports).toEqual(['label'])
    expect(modules.get(title)).toMatchObject({ kind: 'component', digest: hash(corrected) })
  })

  it('emits one signature per refresh family that changes when a hook is added', async () => {
    const compile = createCompiler()
    const body = (hooks) => `import { useState } from 'react'
      export function Title() { ${hooks} return <h2>title</h2> }
      export function Static() { return <p>static</p> }`
    const before = compiledModules(await compile({ [title]: body('useState(0);') })).get(title)
    const after = compiledModules(await compile({ [title]: body('useState(0); useState(1);') }, 2))
    const added = after.get(title)
    const byName = (entry) => Object.fromEntries(entry.families.map((f) => [f.name, f.signature]))
    expect(Object.keys(byName(before))).toEqual(['Title', 'Static'])
    expect(byName(before).Title).toMatch(/^[a-f0-9]{64}$/)
    expect(byName(added).Title).not.toBe(byName(before).Title)
    expect(byName(added).Static).toBe(byName(before).Static)
    const helper = compiledModules(
      await compile({ [`${dir}plain.ts`]: 'export const label = "plain"' }, 3)
    ).get(`${dir}plain.ts`)
    expect(helper).not.toHaveProperty('families')
  })

  it('preserves the reset requirement of a hook selected inside a memoized component', async () => {
    const compile = createCompiler()
    const source = `import React from 'react'
      export const Panel = React.memo(function Panel({ select }) {
        const useModel = select()
        return <p>{useModel()}</p>
      })`
    const entry = compiledModules(await compile({ [title]: source })).get(title)
    expect(entry.families).toContainEqual(
      expect.objectContaining({ name: 'Panel', forceReset: true })
    )
  })

  it('never emits a family named after a call expression source', async () => {
    const schema = `${dir}schema.tsx`
    const installed = {
      id: schema,
      digest: hash('installed'),
      kind: 'root',
      bootFactory: true,
      imports: [],
      exports: ['ActionSchema', 'Panel']
    }
    const compile = createLocalModuleCompiler(
      { abi: LOCAL_MODULE_ABI, boot: true, modules: { [schema]: installed }, packages: {} },
      { designCss: '', env: {}, define: {} }
    )
    const source = `const Base = { object: () => ({ strict: () => ({}) }) }
      export const ActionSchema = Base.object({ kind: 'x', ${'padding: 1, '.repeat(200)} }).strict()
      export function Panel() { return null }`
    const entry = compiledModules(await compile({ ...version, sources: { [schema]: source } })).get(
      schema
    )
    expect(entry.families).toContainEqual(expect.objectContaining({ name: 'Panel' }))
    for (const { name } of entry.families) {
      expect(name.length).toBeLessThanOrEqual(1024)
      expect(name).toMatch(/^[\w$.]+$/)
    }
  })

  it('emits changed barrel and lazy edges without reading helpers or packages', async () => {
    const compile = createCompiler()
    const importer = `${dir}entry.ts`
    const initial = `export { label as title } from './new/helper';
      export function load() { return import('./new/panel') }`
    const first = compiledModules(await compile({ [importer]: initial }))
    expect([...first.keys()]).toEqual([importer])
    expect(first.get(importer)?.imports).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          spec: './new/helper',
          key: `${dir}new/helper`,
          reexport: true,
          bindings: [{ imported: 'label', exported: 'title' }]
        }),
        expect.objectContaining({ spec: './new/panel', key: `${dir}new/panel`, lazy: true })
      ])
    )

    const edited = initial.replace('./new/helper', 'local-module-package-not-installed')
    const second = compiledModules(await compile({ [importer]: edited }, 2)).get(importer)
    expect(second?.imports).toContainEqual(
      expect.objectContaining({
        spec: 'local-module-package-not-installed',
        key: 'local-module-package-not-installed'
      })
    )
    expect(second?.imports.some(({ spec }) => spec === './new/helper')).toBe(false)
  })

  it('skips unmodified protected sources but refuses edits even if the new body is pure', async () => {
    const worklet = `${dir}audio.ts`
    const workletVariant = `${worklet}?worker&url`
    const installed = 'export const revision = "installed"'
    const compile = createCompiler({
      [root]: {
        id: root,
        digest: hash(installed),
        kind: 'root',
        imports: [],
        exports: ['revision']
      },
      [workletVariant]: {
        id: workletVariant,
        digest: hash(installed),
        kind: 'root',
        imports: [],
        exports: ['default']
      }
    })
    expect(compiledModules(await compile({ [root]: installed, [worklet]: installed })).size).toBe(0)
    expectFailure(
      await compile({ [root]: 'export const revision = "edited"' }, 2),
      /store\/index\.ts: Reload required/
    )
    expect(
      compiledModules(await compile({ [worklet]: 'export const revision = "edited"' }, 3)).get(
        workletVariant
      )
    ).toMatchObject({
      kind: 'root',
      body: '',
      reason: expect.stringMatching(/requires an isolated build/)
    })
    expect(
      compiledModules(await compile({ 'src/preload/index.ts': installed }, 4)).get(
        'src/preload/index.ts'
      )
    ).toMatchObject({ kind: 'root', body: '' })
  })

  it('stages host-target sources as metadata-only roots without compiling or running them', async () => {
    const compile = createCompiler()
    const throwing = 'throw new Error("must never run")\nimport "./missing"'
    const ids = [
      'src/main/x.ts',
      'src/preload/x.ts',
      'src/cli/x.ts',
      'package.json',
      'pnpm-lock.yaml',
      'mobile/src/x.ts',
      'native/quirky-sidecar/src/main.rs'
    ]
    const modules = compiledModules(
      await compile(Object.fromEntries(ids.map((id) => [id, throwing])))
    )
    expect(modules.size).toBe(ids.length)
    for (const id of ids) {
      expect(modules.get(id)).toEqual({
        id,
        digest: hash(throwing),
        kind: 'root',
        imports: [],
        exports: [],
        body: '',
        hash: hash(''),
        reason: expect.stringMatching(/^host target \w+: requires an isolated build$/)
      })
    }
    expect(modules.get('src/cli/x.ts')?.reason).toContain('host target cli')
    expect(modules.get('native/quirky-sidecar/src/main.rs')?.reason).toContain('host target native')
  })

  it('compiles an installed root as a boot factory only when the window boot can evaluate it', async () => {
    const bootable = `${dir}startup.ts`
    const native = `${dir}native-startup.ts`
    const installed =
      'window.addEventListener("resize", () => {}); export const label = "installed"'
    const entry = (id, bootFactory) => ({
      id,
      digest: hash(installed),
      kind: 'root',
      imports: [],
      exports: ['label'],
      ...(bootFactory ? { bootFactory } : {})
    })
    const compile = createLocalModuleCompiler(
      {
        abi: LOCAL_MODULE_ABI,
        boot: true,
        modules: { [bootable]: entry(bootable, true), [native]: entry(native) },
        packages: {}
      },
      { designCss: '', env: {}, define: {} }
    )
    const edited = installed.replace('installed', 'edited')
    const modules = compiledModules(
      await compile({ ...version, sequence: 1, sources: { [bootable]: edited } })
    )
    expect(modules.get(bootable)).toMatchObject({
      kind: 'root',
      digest: hash(edited),
      exports: ['label'],
      body: expect.stringMatching(/^globalThis\.__quirkyLocalModules\.define\(/)
    })
    expectFailure(
      await compile({ ...version, sequence: 2, sources: { [native]: edited } }),
      /native-startup\.ts: Reload required.*isolated build/
    )
    expectFailure(
      await compile({
        ...version,
        sequence: 3,
        sources: { [bootable]: `await Promise.resolve(); ${edited}` }
      }),
      /startup\.ts: Reload required.*top-level await.*isolated build/
    )
  })

  it('compiles only the routed standalone worker and never executes its module', async () => {
    const compile = createCompiler()
    const source = `import type { FontName } from 'local-module-worker-types-not-installed';
      export function run(values: FontName[]) { return values.filter(Boolean) }
      throw new Error('not for the compiler to execute')`
    const worker = compiledModules(await compile({ [fontWorker]: source })).get(fontWorker)
    expect(worker).toMatchObject({
      kind: 'worker',
      digest: hash(source),
      imports: [],
      exports: ['run']
    })
    expect(worker?.hash).toBe(hash(worker.body))
    expect(
      compiledModules(await compile({ 'src/main/local-modules/other.worker.ts': source }, 2)).get(
        'src/main/local-modules/other.worker.ts'
      )
    ).toMatchObject({ kind: 'root', body: '', reason: expect.stringContaining('isolated build') })
    expectFailure(
      await compile({ [fontWorker]: `${source}\nexport const another = 1` }, 3),
      /must export only run/
    )
    expectFailure(
      await compile({ [fontWorker]: `import './not-approved'\n${source}` }, 4),
      /standalone/
    )
    expectFailure(
      await compile({ [fontWorker]: `${source}\nawait Promise.resolve()` }, 5),
      /top-level await/
    )
  })

  it('compiles every routed service worker and refuses unlisted worker sources', async () => {
    const compile = createCompiler()
    const source = `export function run(text: string) { return text.split('\\n') }`
    const worker = compiledModules(await compile({ [gitStatusWorker]: source })).get(
      gitStatusWorker
    )
    expect(worker).toMatchObject({
      kind: 'worker',
      digest: hash(source),
      imports: [],
      exports: ['run']
    })
    expect(
      compiledModules(
        await compile({ 'src/main/local-modules/services/unlisted.worker.ts': source }, 2)
      ).get('src/main/local-modules/services/unlisted.worker.ts')
    ).toMatchObject({ kind: 'root', body: '' })
    expectFailure(await compile({ [gitStatusWorker]: `import './x'\n${source}` }, 3), /standalone/)
  })

  it('hashes binary and UTF-8 asset bytes and includes encoded CSS edges in the revision', async () => {
    const compile = createCompiler()
    const png = 'resources/local-modules-fixture/texture.png'
    const svg = `${dir}texture.svg`
    const css = `${dir}theme.css`
    const pngBytes = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+yVb8AAAAASUVORK5CYII=',
      'base64'
    )
    const svgText = '<svg xmlns="http://www.w3.org/2000/svg"><title>λ</title></svg>'
    const cssText = '.sample { background-image: url("./texture.svg"); }'
    const modules = compiledModules(
      await compile({
        [png]: pngBytes.toString('base64'),
        [svg]: svgText,
        [css]: cssText
      })
    )
    for (const [id, bytes] of [
      [png, pngBytes],
      [svg, Buffer.from(svgText)]
    ]) {
      expect(modules.get(id)).toMatchObject({
        kind: 'asset',
        digest: hash(bytes),
        hash: hash(bytes),
        body: bytes.toString('base64')
      })
    }
    const stylesheet = modules.get(css)
    expect(stylesheet).toMatchObject({
      kind: 'style',
      digest: hash(cssText),
      imports: [expect.objectContaining({ key: svg })]
    })
    expect(stylesheet?.hash).toBe(hash(stylesheet.body))
  })

  it('emits a new utility on the same save and removes it without recompiling the consumer', async () => {
    const compile = createCompiler()
    const sheet = 'src/renderer/src/assets/main.css'
    const component = 'export function Title() { return <h2 className="local-title">proof</h2> }'
    const css = '@tailwind utilities; @utility local-title { letter-spacing: 3px; }'
    const together = compiledModules(await compile({ [title]: component, [sheet]: css }))
    expect(together.get(sheet).body).toMatch(/\.local-title\s*\{[^}]*letter-spacing: 3px/)
    const separate = compiledModules(await compile({ [sheet]: css }, 2))
    expect(separate.get(sheet).body).toBe(together.get(sheet).body)
    const removed = compiledModules(
      await compile({ [sheet]: '@tailwind utilities;', [title]: component }, 3)
    )
    expect(removed.get(sheet).body).not.toContain('.local-title')
    expect(removed.get(title).style?.body ?? '').not.toContain('.local-title')
  })

  it('refuses functional utility definitions rather than publishing missing styles', async () => {
    const compile = createCompiler()
    expectFailure(
      await compile({ [`${dir}panel.css`]: '@utility tab-* { tab-size: --value(integer); }' }),
      /functional @utility definitions require a rebuild/
    )
  })

  it('stages renderer utility CSS as a separately hashed artifact', async () => {
    const compile = createCompiler(
      {},
      '@theme { --color-local-proof: #126789; }\n@tailwind utilities;'
    )
    const source = 'export function Title() { return <h2 className="bg-local-proof">proof</h2> }'
    const component = compiledModules(await compile({ [title]: source })).get(title)
    expect(component?.style?.body).toContain('.bg-local-proof')
    expect(component?.style?.hash).toBe(hash(component.style.body))
    expect(component?.hash).toBe(hash(component.body))
  })
})
