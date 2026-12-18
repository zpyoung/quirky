import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Window } from 'happy-dom'
import { expect, it } from 'vitest'
import {
  compileStyle,
  compileStyleModule,
  compileUtilities,
  createInstalledStylePlugin,
  scanStyleDependencies
} from '../module-lab/styles.mjs'
import { assembleStyle, markStyleImport, styleReferences } from '../module-lab/style-assets.mjs'
import { createStyleRuntime } from '../module-lab/style-runtime.js'

const require = createRequire(import.meta.url)
const design = `${readFileSync(require.resolve('tailwindcss/theme.css'), 'utf8')}
@theme inline { --color-peer-4: var(--peer-4); }
@theme { --text-settings-detail: .78125rem; }
@custom-variant can-hover (@media (hover: hover));`
const sourceDir = 'src/renderer/src/panel/'
const cssId = `${sourceDir}panel.css`
const child = `${sourceDir}detail.css`
const assetId = 'resources/local icon.svg'
const component = `${sourceDir}Panel.tsx`

it('compiles theme, default and variant utilities only from the edited module', async () => {
  const source = `const size = 'text-settings-detail';
export const Panel = () => <div className={\`p-2 \${size} text-peer-4 can-hover:underline z-[31415]\`} />;`
  const first = await compileUtilities(component, source, design)
  expect(first.body).toContain('color: var(--peer-4)')
  expect(first.body).toContain('font-size: var(--text-settings-detail')
  expect(first.body).toContain('padding: calc(var(--spacing')
  expect(first.body).toContain('@media (hover: hover)')
  expect(first.body).toContain('z-index: 31415')
  expect(first.body).not.toMatch(/@layer base|::backdrop|\.z-50\b/)

  const unrelated = await compileUtilities(component, 'const cls = "z-[27182]"', design)
  expect(unrelated.body).toContain('z-index: 27182')
  expect(unrelated.body).not.toContain('31415')
  expect(unrelated.body).not.toContain('--peer-4')
})

it('expands imported CSS at its conditional position and resolves the active asset', async () => {
  const patch = await compileStyle(
    cssId,
    `
@import './detail.css' layer(panel) supports(display: grid) screen;
.sample { @apply text-peer-4; }
`,
    design
  )
  const detail = scanStyleDependencies(
    child,
    String.raw`.sample { mask-image: u\72l("../../../../resources/local%20icon.svg#bird"); }`
  )
  expect(patch.imports).toEqual([{ spec: './detail.css', key: child, names: [] }])
  expect(detail.imports).toEqual([
    {
      spec: '../../../../resources/local%20icon.svg#bird',
      key: assetId,
      names: ['default']
    }
  ])
  const result = assembleStyle(patch.body, {
    style: (id) => (id === child ? detail.body : undefined),
    asset: (id) => (id === assetId ? 'quirky-local-module://artifact/active/icon.svg' : ''),
    changed: (id) => id === child || id === assetId
  })
  expect(result.body).toMatch(
    /@layer panel\s*\{\s*@supports \(display: grid\)\s*\{\s*@media screen\s*\{/
  )
  expect(result.body).toContain('url("quirky-local-module://artifact/active/icon.svg#bird")')
  expect(result.body.indexOf('mask-image:')).toBeLessThan(
    result.body.indexOf('color: var(--peer-4)')
  )
  expect(result.active).toEqual(new Set([assetId, child]))
  expect(styleReferences(detail.body).assets).toEqual(new Set([assetId]))
})

it('rejects remote CSS dependencies and bounds repeated import expansion', () => {
  expect(() => scanStyleDependencies(cssId, `@import 'https://example.test/theme.css';`)).toThrow(
    'local stylesheet'
  )
  expect(() =>
    scanStyleDependencies(cssId, `.x { background: image-set('https://example.test/i.svg' 1x); }`)
  ).toThrow('local asset')
  expect(() =>
    scanStyleDependencies(cssId, `.x { background: url('../../../../../outside.svg'); }`)
  ).toThrow('escapes the source graph')
  const graph = {
    style: () => '.detail { display: grid }',
    asset: () => '',
    changed: () => true
  }
  expect(() => assembleStyle(markStyleImport(child).repeat(5), graph, 30)).toThrow('size limit')
  expect(() =>
    assembleStyle(markStyleImport(child), {
      ...graph,
      style: () => markStyleImport(child)
    })
  ).toThrow('import cycle')
})

it('replaces and restores nested installed styles without changing sibling order', () => {
  const root = mkdtempSync(join(tmpdir(), 'quirky-local-css-'))
  try {
    const file = join(root, cssId)
    const source = `@import './detail.css';\n.row { opacity: .6 }`
    const detail = `.row { opacity: .2; mask-image: url('../../../../resources/local%20icon.svg') }`
    mkdirSync(dirname(file), { recursive: true })
    mkdirSync(join(root, 'resources'))
    writeFileSync(file, source)
    writeFileSync(join(root, child), detail)
    writeFileSync(join(root, assetId), '<svg xmlns="http://www.w3.org/2000/svg"/>')
    let installed
    const entries = new Map()
    const plugin = createInstalledStylePlugin({
      root,
      onEntry(entry) {
        entries.set(entry.id, entry)
      },
      onStyles(manifest) {
        installed = manifest
      }
    })
    const emitted = new Map()
    const context = {
      emitFile(asset) {
        const name = `local-assets/${asset.name.replaceAll(' ', '-')}`
        emitted.set(name, { ...asset, fileName: name })
        return name
      },
      getFileName: (name) => name
    }
    const outputName = 'local-assets/index.css'
    const output = plugin.transform.call(context, source, file)
    const bundle = {
      ...Object.fromEntries(emitted),
      [outputName]: {
        type: 'asset',
        fileName: outputName,
        source: `.row { opacity: .1 }\n${output}`
      }
    }
    plugin.generateBundle.call(context, {}, bundle)
    expect(bundle[outputName].source).toContain('url("local-icon.svg")')
    expect(entries.get(child).imports[0].key).toBe(assetId)

    const compose = (changed) =>
      assembleStyle(installed.sheets[outputName], {
        style: (id) =>
          changed.has(id) && id === child ? '.row { opacity: .4 }' : installed.styles[id],
        asset: (id) =>
          changed.has(id)
            ? 'quirky-local-module://artifact/replaced/icon.svg'
            : installed.assets[id],
        changed: (id) => changed.has(id)
      }).body
    const patched = compose(new Set([child, assetId]))
    expect(patched.match(/opacity: \.[0-9]/g)).toEqual([
      'opacity: .1',
      'opacity: .4',
      'opacity: .6'
    ])
    expect(patched).not.toContain('mask-image')
    const assetOnly = compose(new Set([assetId]))
    expect(assetOnly.match(/opacity: \.[0-9]/g)).toEqual([
      'opacity: .1',
      'opacity: .2',
      'opacity: .6'
    ])
    expect(assetOnly).toContain('url("quirky-local-module://artifact/replaced/icon.svg")')
    expect(compose(new Set())).toContain('url("local-assets/local-icon.svg")')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('stages links without replacing installed CSS, then commits and detaches at the same slot', async () => {
  const window = new Window({
    url: 'file:///Quirky.app/renderer/local-index.html',
    settings: { disableCSSFileLoading: true, handleDisabledFileLoadingAsSuccess: true }
  })
  try {
    const { document } = window
    const id = 'local-assets/index.css'
    document.head.innerHTML = `<link rel="stylesheet" href="${id}" media="screen"><link rel="stylesheet" href="local-assets/other.css">`
    const original = document.head.firstElementChild
    const unrelated = original.nextElementSibling
    const runtime = createStyleRuntime(document)
    const first = {
      revision: 1,
      modules: [{ id, kind: 'style', url: 'quirky-local-module://artifact/replacement.css' }]
    }
    const staged = await runtime.stageStyles(first)
    const link = document.head.firstElementChild
    expect(link.media).toBe('not all')
    expect(original.media).toBe('screen')
    staged.commit()
    expect(link.media).toBe('screen')
    expect(original.media).toBe('not all')
    expect(original.nextElementSibling).toBe(unrelated)

    const aborted = new AbortController()
    const next = runtime.stageStyles(
      {
        revision: 2,
        modules: [{ ...first.modules[0], url: 'quirky-local-module://artifact/stale.css' }]
      },
      first,
      aborted.signal
    )
    aborted.abort(new Error('Superseded edit'))
    await expect(next).rejects.toThrow('Superseded edit')
    expect(link.media).toBe('screen')
    expect(original.media).toBe('not all')
    expect([...document.head.children]).toEqual([link, original, unrelated])

    const discarded = await runtime.stageStyles(
      {
        revision: 3,
        modules: [{ ...first.modules[0], url: 'quirky-local-module://artifact/discarded.css' }]
      },
      first
    )
    discarded.discard()
    expect([...document.head.children]).toEqual([link, original, unrelated])
    expect(link.media).toBe('screen')
    expect(original.media).toBe('not all')

    const reset = await runtime.stageStyles({ revision: 0, modules: [] }, first)
    reset.commit()
    expect([...document.head.children]).toEqual([original, unrelated])
    expect(original.media).toBe('screen')
  } finally {
    await window.happyDOM.close()
  }
})

it('uses an imported fallback only after demand and when the window has no covering sheet', async () => {
  const window = new Window({
    url: 'file:///Quirky.app/renderer/local-space.html',
    settings: { disableCSSFileLoading: true, handleDisabledFileLoadingAsSuccess: true }
  })
  try {
    const { document } = window
    const path = 'local-assets/index.css'
    const url = 'quirky-local-module://artifact/fallback.css'
    const runtime = createStyleRuntime(document, { [path]: [cssId] })
    const snapshot = {
      revision: 1,
      modules: [
        { id: component, kind: 'component', imports: [{ key: cssId, lazy: true }] },
        { id: cssId, kind: 'style', url, styleUrl: url }
      ]
    }
    const staged = await runtime.stageStyles(snapshot)
    staged.commit()
    const fallback = document.head.lastElementChild
    runtime.activateModuleStyles(component)
    expect(fallback.media).toBe('not all')
    runtime.activateModuleStyles(cssId)
    expect(fallback.media).toBe('all')

    const installed = document.createElement('link')
    installed.rel = 'stylesheet'
    installed.href = path
    document.head.prepend(installed)
    const covered = await runtime.stageStyles({ ...snapshot, revision: 2 }, snapshot)
    covered.commit()
    expect(fallback.media).toBe('not all')
    expect(installed.getAttribute('media')).toBeNull()
  } finally {
    await window.happyDOM.close()
  }
})

it('scopes CSS Module classes with the installed naming scheme and keeps globals', async () => {
  const modulePath = `${sourceDir}panel.module.css`
  const source = `.card { color: red }
.card:hover .title-bar, :global(.keep) .card:not(.muted) { margin: 0 }
@media (min-width: 1px) { .muted { opacity: .5 } }
:global .plain .local-after-global { top: 0 }
[data-kind=".card"] .a:is(.b, :global(.c)) { top: 1px }`
  const first = await compileStyleModule(modulePath, source, design)
  const names = Object.fromEntries(first.classes)
  expect(Object.keys(names)).toEqual(['card', 'title-bar', 'muted', 'a', 'b'])
  expect(names.card).toMatch(/^_card_[a-z0-9]{1,5}_\d+$/)
  expect(first.body).toContain(`.${names.card}:hover .${names['title-bar']}`)
  expect(first.body).toContain(`.keep .${names.card}:not(.${names.muted})`)
  expect(first.body).toContain('.plain .local-after-global')
  expect(first.body).toContain(`[data-kind=".card"] .${names.a}:is(.${names.b}, .c)`)

  const again = await compileStyleModule(modulePath, source, design)
  expect(again.classes).toEqual(first.classes)
  const edited = await compileStyleModule(modulePath, `${source}\n.extra { top: 2px }`, design)
  expect(edited.classes.length).toBe(first.classes.length + 1)
  expect(Object.fromEntries(edited.classes).card).not.toBe(names.card)
})

it('refuses CSS Module features it cannot scope instead of guessing', async () => {
  const modulePath = `${sourceDir}panel.module.css`
  for (const [css, feature] of [
    ['@keyframes spin { to { opacity: 0 } }', '@keyframes'],
    ['.a { animation: spin 1s }', 'animation'],
    ['.a { composes: b from "./other.module.css" }', 'composes'],
    ['#panel { top: 0 }', 'id selector'],
    ['.a\\:b { top: 0 }', 'escaped selector']
  ]) {
    expect(await compileStyleModule(modulePath, css, design)).toEqual({ unsupported: feature })
  }
})
