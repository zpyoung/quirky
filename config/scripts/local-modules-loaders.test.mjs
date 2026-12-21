import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import { LOCAL_MODULE_ABI } from '../../src/shared/local-modules/artifacts'
import { createLocalModuleCompiler } from '../module-lab/compiler.mjs'

const dir = 'src/renderer/src/loader-fixture/'
const version = { bindingId: 'fixture', epoch: 2, sequence: 1, baseRevision: 4 }
const installedDigest = createHash('sha256').update('installed').digest('hex')

function installedEntry(id, exports = ['default'], kind = 'root') {
  return { id, digest: installedDigest, kind, imports: [], exports }
}

function createCompiler(installed = []) {
  const modules = Object.fromEntries(installed.map((entry) => [entry.id, entry]))
  const compile = createLocalModuleCompiler(
    { abi: LOCAL_MODULE_ABI, modules, packages: {} },
    { designCss: '', env: {}, define: {} }
  )
  let sequence = 0
  return async (sources) => {
    const reply = await compile({ ...version, sequence: ++sequence, sources })
    return reply.ok
      ? { ok: true, modules: new Map(reply.build.modules.map((entry) => [entry.id, entry])) }
      : reply
  }
}

const defined = globalThis.__quirkyLocalModules
afterEach(() => {
  globalThis.__quirkyLocalModules = defined
})

/** Runs a compiled helper's factory against an empty linker to read the exports it produces. */
function exportsOf(entry) {
  let factory
  globalThis.__quirkyLocalModules = { define: (_id, _imports, body) => (factory = body) }
  new Function(entry.body)()
  const exports = {}
  const noop = () => undefined
  factory({}, exports, noop, noop, noop, noop)
  return exports
}

describe('local module loaders', () => {
  it('turns JSON into a default object plus named exports for identifier keys', async () => {
    const id = `${dir}catalog.json`
    const compile = createCompiler([installedEntry(id, ['default', 'greeting'])])
    const source =
      '\ufeff{"greeting":"hi","not-valid":1,"class":2,"__proto__":{"own":true},"n":{"k":[1,2]}}'
    const { modules } = await compile({ [id]: source })
    const entry = modules.get(id)
    expect(entry).toMatchObject({ kind: 'helper', imports: [] })
    expect([...entry.exports].sort()).toEqual(['default', 'greeting', 'n'])
    const exports = exportsOf(entry)
    expect(exports.greeting).toBe('hi')
    expect(exports.n).toEqual({ k: [1, 2] })
    expect(Object.hasOwn(exports.default, '__proto__')).toBe(true)
    expect(Object.getPrototypeOf(exports.default)).toBe(Object.prototype)
    expect(exports.default['not-valid']).toBe(1)
  })

  it('exports only the default for large JSON like the installed build', async () => {
    const id = `${dir}big.json`
    const compile = createCompiler()
    const { modules } = await compile({ [id]: JSON.stringify({ key: 'x'.repeat(11_000) }) })
    expect(modules.get(id)?.exports).toEqual(['default'])
  })

  it('refuses JSON that is not JSON, so renaming code to .json never runs it', async () => {
    const id = `${dir}payload.json`
    const compile = createCompiler()
    for (const source of [
      'export const a = 1',
      '({}).constructor.constructor("process.exit(1)")()',
      '{"a": 1,}',
      '[1, 2'
    ]) {
      expect(await compile({ [id]: source })).toEqual({
        ok: false,
        error: expect.stringMatching(/payload\.json: Invalid JSON/)
      })
    }
  })

  it('exports ?raw text as an inert string, never as module code', async () => {
    const id = `${dir}note.txt?raw`
    const compile = createCompiler([installedEntry(id)])
    const text = 'export const run = () => {}\nglobalThis.__loaderProbe = "ran"\n`${x}`'
    const { modules } = await compile({ [`${dir}note.txt`]: text })
    const entry = modules.get(id)
    expect(entry).toMatchObject({ kind: 'helper', exports: ['default'], imports: [] })
    expect(exportsOf(entry).default).toBe(text)
    expect(globalThis.__loaderProbe).toBeUndefined()
    expect(modules.has(`${dir}note.txt`)).toBe(false)
  })

  it('keeps a plain .txt URL asset as bytes even when its content looks like a script', async () => {
    const id = `${dir}note.txt`
    const compile = createCompiler([installedEntry(id, ['default'], 'asset')])
    const script = 'export const hijack = () => process.exit(1)'
    const { modules } = await compile({ [id]: script })
    expect(modules.get(id)).toMatchObject({
      kind: 'asset',
      exports: ['default'],
      body: Buffer.from(script).toString('base64')
    })
  })

  it('serves an SVG as a URL asset, as raw text, and as an inline data URL under separate ids', async () => {
    const id = `${dir}mark.svg`
    const raw = `${id}?raw`
    const inline = `${id}?inline`
    const compile = createCompiler([
      installedEntry(id, ['default'], 'asset'),
      installedEntry(raw),
      installedEntry(inline)
    ])
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0"/></svg>'
    const { modules } = await compile({ [id]: svg })
    expect([...modules.keys()].sort()).toEqual([id, inline, raw])
    expect(modules.get(id)?.kind).toBe('asset')
    expect(exportsOf(modules.get(raw)).default).toBe(svg)
    expect(exportsOf(modules.get(inline)).default).toBe(
      `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`
    )
  })

  it('inlines binary assets from their base64 bytes', async () => {
    const id = `${dir}pixel.png?inline`
    const compile = createCompiler([installedEntry(id)])
    const bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64')
    const { modules } = await compile({ [`${dir}pixel.png`]: bytes })
    expect(exportsOf(modules.get(id)).default).toBe(`data:image/png;base64,${bytes}`)
  })

  it('compiles CSS Modules into a class map helper that carries its stylesheet', async () => {
    const id = `${dir}card.module.css`
    const compile = createCompiler([installedEntry(id, ['default', 'card'])])
    const { modules } = await compile({
      [id]: '.card { color: red }\n.card .title { margin: 0 }'
    })
    const entry = modules.get(id)
    expect(entry).toMatchObject({
      kind: 'helper',
      exports: expect.arrayContaining(['default', 'card', 'title'])
    })
    const { default: map, card, title } = exportsOf(entry)
    expect(map).toEqual({ card, title })
    expect(card).toMatch(/^_card_[a-z0-9]+_\d+$/)
    expect(entry.style.body).toContain(`.${card} .${title}`)
    expect(entry.style.body).not.toContain('.card ')

    const changed = await compile({ [id]: '.card { color: blue }\n.card .title { margin: 0 }' })
    expect(exportsOf(changed.modules.get(id)).card).not.toBe(card)
  })

  it('routes CSS Module features it cannot scope to a window boot', async () => {
    const id = `${dir}spin.module.css`
    const compile = createCompiler([installedEntry(id, ['default', 'spin'])])
    const { modules } = await compile({ [id]: '@keyframes spin { to { opacity: 0 } }' })
    expect(modules.get(id)).toMatchObject({
      kind: 'root',
      body: '',
      exports: ['default', 'spin'],
      reason: expect.stringMatching(/^requires an isolated build/)
    })
  })

  it('never evaluates worker constructors or WASM live', async () => {
    const worker = `${dir}audio.ts?worker`
    const shared = `${dir}audio.ts?sharedworker`
    const url = `${dir}audio.ts?worker&url`
    const wasm = `${dir}codec.wasm`
    const compile = createCompiler([
      installedEntry(worker),
      installedEntry(shared),
      installedEntry(url),
      installedEntry(wasm)
    ])
    const { modules } = await compile({
      [`${dir}audio.ts`]: 'throw new Error("must never run")',
      [wasm]: Buffer.from([0, 97, 115, 109]).toString('base64')
    })
    expect([...modules.keys()].sort()).toEqual([shared, worker, url, wasm])
    for (const entry of modules.values()) {
      expect(entry).toMatchObject({
        kind: 'root',
        body: '',
        imports: [],
        reason: expect.stringMatching(/^requires an isolated build/)
      })
    }
  })

  it('leaves unchanged variants alone', async () => {
    const id = `${dir}note.txt?raw`
    const text = 'unchanged'
    const compile = createCompiler([
      { ...installedEntry(id), digest: createHash('sha256').update(text).digest('hex') }
    ])
    expect((await compile({ [`${dir}note.txt`]: text })).modules.size).toBe(0)
  })
})
