import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import ts from 'typescript-api'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { LanguageOverlay } from '../../shared/plugins/language-navigation'
import { CompilerLibraries } from './compiler-libraries'
import type { LanguageQuestion } from './language-question'
import { TypescriptNavigation } from './typescript-navigation'

const libraries = new CompilerLibraries(
  dirname(createRequire(__filename).resolve('typescript-api'))
)
const LIB = `export interface Shape { area(): number }
export class Box implements Shape { area() { return 1 } }
export function build(): Shape { return new Box() }
`
const APP = `import { build } from './lib'
const size: string = build().area()
`

let parent: string
let root: string
let nextId = 0

beforeEach(() => {
  parent = realpathSync(mkdtempSync(join(tmpdir(), 'quirky-navigation-')))
  root = join(parent, 'workspace')
  write('src/lib.ts', LIB)
  write('src/app.ts', APP)
  write(
    'tsconfig.json',
    JSON.stringify({ compilerOptions: { strict: true, types: [] }, include: ['src'] })
  )
})

afterEach(() => {
  rmSync(parent, { recursive: true, force: true })
})

function write(path: string, content: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), content)
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

function navigationOver(configuration: string | null = null) {
  const navigation = new TypescriptNavigation(ts, libraries, root, configuration)
  return (
    kind: LanguageQuestion['kind'],
    relativePath: string,
    {
      sources,
      at,
      overlays = [],
      limit = 100,
      readAs,
      cancelPath = join(parent, 'never')
    }: {
      sources?: string[]
      at?: string
      overlays?: LanguageOverlay[]
      limit?: number
      /** What the caller last read, when that is not what the file holds now. */
      readAs?: string
      cancelPath?: string
    } = {}
  ) => {
    const text =
      readAs ??
      overlays.find((overlay) => overlay.relativePath === relativePath)?.content ??
      readFileSync(join(root, relativePath), 'utf8')
    const before = at === undefined ? [] : text.slice(0, text.indexOf(at)).split('\n')
    return navigation.answer({
      type: 'question',
      id: ++nextId,
      ...(sources ? { sources } : {}),
      overlays,
      question: {
        kind,
        document: { relativePath, contentDigest: sha256(text) },
        position:
          at === undefined ? null : { line: before.length, column: before.at(-1)!.length + 1 },
        limit
      },
      cancelPath
    })
  }
}

const SOURCES = ['src/app.ts', 'src/lib.ts', 'tsconfig.json']

describe('what each question finds', () => {
  it('follows a call to its definition and an interface to what implements it', () => {
    const ask = navigationOver()
    expect(ask('definition', 'src/app.ts', { sources: SOURCES, at: 'build()' })).toMatchObject({
      status: 'ok',
      configuration: 'tsconfig.json',
      partial: [],
      locations: [
        {
          origin: 'source',
          relativePath: 'src/lib.ts',
          contentDigest: sha256(LIB),
          name: 'build',
          range: { startLine: 3, startColumn: 17, endLine: 3, endColumn: 22 }
        }
      ]
    })
    expect(ask('implementations', 'src/app.ts', { at: 'area()' })).toMatchObject({
      locations: [{ relativePath: 'src/lib.ts', range: { startLine: 2, startColumn: 37 } }]
    })
  })

  it('counts every reference once and says how many the limit left out', () => {
    const ask = navigationOver()
    const all = ask('references', 'src/lib.ts', { sources: SOURCES, at: 'build()' })
    expect(all).toMatchObject({
      omitted: 0,
      locations: [
        { relativePath: 'src/lib.ts', definition: true },
        { relativePath: 'src/app.ts', range: { startLine: 1 } },
        { relativePath: 'src/app.ts', range: { startLine: 2 } }
      ]
    })
    expect(ask('references', 'src/lib.ts', { at: 'build()', limit: 1 })).toMatchObject({
      locations: [{ relativePath: 'src/lib.ts' }],
      omitted: 2,
      partial: ['result_limit']
    })
  })

  it('describes a name by its type and documentation', () => {
    write('src/lib.ts', LIB.replace('export function', '/** Makes a box. */\nexport function'))
    const ask = navigationOver()
    const described = ask('symbol', 'src/app.ts', { sources: SOURCES, at: 'build()' })
    expect(described).toMatchObject({
      status: 'ok',
      symbol: {
        kind: 'alias',
        signature: '(alias) build(): Shape\nimport build',
        documentation: 'Makes a box.',
        range: { startLine: 2, startColumn: 22, endLine: 2, endColumn: 27 }
      },
      locations: []
    })
    expect(ask('symbol', 'src/app.ts', { at: "from './lib'" })).toMatchObject({ symbol: null })
  })

  it('names a package or the standard library instead of a file in it', () => {
    write('node_modules/dep/package.json', '{"name":"dep","types":"index.d.ts"}')
    write('node_modules/dep/index.d.ts', 'export declare function used(value: unknown): void\n')
    write('src/dep.ts', "import { used } from 'dep'\nused([1].map(String))\n")
    const ask = navigationOver()
    const sources = [...SOURCES, 'src/dep.ts']
    expect(ask('definition', 'src/dep.ts', { sources, at: 'used([' })).toMatchObject({
      locations: [{ origin: 'dependency', package: 'dep', name: 'used' }]
    })
    expect(ask('definition', 'src/dep.ts', { at: 'map(' })).toMatchObject({
      locations: [{ origin: 'standard_library', name: 'map' }]
    })
  })
})

describe('exact versions', () => {
  it('moves the generation with any file behind the answer, and back with it', () => {
    const ask = navigationOver()
    const generationOf = () => {
      const answer = ask('diagnostics', 'src/app.ts', { sources: SOURCES })
      return answer.status === 'ok' ? answer.generation : answer.status
    }
    const before = generationOf()
    expect(generationOf()).toBe(before)
    write('src/lib.ts', LIB.replace('area(): number', 'area(): string'))
    expect(generationOf()).not.toBe(before)
    write('src/lib.ts', LIB)
    expect(generationOf()).toBe(before)
  })

  it('refuses a digest the file no longer has', () => {
    write('src/app.ts', `${APP}// edited\n`)
    expect(
      navigationOver()('diagnostics', 'src/app.ts', { sources: SOURCES, readAs: APP })
    ).toEqual({ status: 'stale' })
  })

  it('keeps conflicting buffers and the saved file in programs of their own', () => {
    const ask = navigationOver()
    const buffer = (version: string, returns: string) => ({
      relativePath: 'src/lib.ts',
      version,
      content: LIB.replaceAll('number', returns).replace('return 1', "return 'x'")
    })
    const messages = (overlays: LanguageOverlay[]) => {
      const answer = ask('diagnostics', 'src/app.ts', { sources: SOURCES, overlays })
      return answer.status === 'ok' ? answer.diagnostics.map(({ message }) => message) : answer
    }
    const saved = ["Type 'number' is not assignable to type 'string'."]
    expect(messages([])).toEqual(saved)
    expect(messages([buffer('v1', 'string')])).toEqual([])
    expect(messages([buffer('v2', 'boolean')])).toEqual([
      "Type 'boolean' is not assignable to type 'string'."
    ])
    expect(messages([buffer('v1', 'string')])).toEqual([])
    expect(messages([])).toEqual(saved)
  })

  it('cites the buffer an answer came from', () => {
    const ask = navigationOver()
    const content = `\n${LIB}`
    expect(
      ask('definition', 'src/app.ts', {
        sources: SOURCES,
        at: 'build()',
        overlays: [{ relativePath: 'src/lib.ts', version: 'v1', content }]
      })
    ).toMatchObject({
      locations: [{ contentDigest: sha256(content), overlayVersion: 'v1', range: { startLine: 4 } }]
    })
  })

  it('stops when nobody waits any more', () => {
    write('src/cancelled', '')
    expect(
      navigationOver()('references', 'src/lib.ts', {
        sources: SOURCES,
        at: 'build()',
        cancelPath: join(root, 'src/cancelled')
      })
    ).toEqual({ status: 'cancelled' })
  })
})

describe('what stays out of reach', () => {
  it.each([
    ['an absolute path', () => join(parent, 'private')],
    ['a path above the workspace', () => '../../private'],
    ['a file left out of the listing', () => './ignored']
  ])('answers the same for %s whether or not it exists', (_name, specifier) => {
    write('src/ignored.ts', 'export const value = 1\n')
    writeFileSync(join(parent, 'private.ts'), 'export const value = 1\n')
    const code = (path: string) => {
      write('src/probe.ts', `import { value } from '${path}'\nvalue\n`)
      const answer = navigationOver()('diagnostics', 'src/probe.ts', {
        sources: [...SOURCES, 'src/probe.ts']
      })
      return answer.status === 'ok'
        ? { codes: answer.diagnostics.map((row) => row.code), partial: answer.partial }
        : answer
    }
    const existing = code(specifier())
    expect(existing).toEqual({ codes: [2307], partial: ['unresolved_imports'] })
    expect(code(`${specifier()}-missing`)).toEqual(existing)
  })

  it('never follows a link out of the workspace', () => {
    writeFileSync(join(parent, 'private.ts'), 'export const value = 1\n')
    mkdirSync(join(parent, 'outside'))
    writeFileSync(join(parent, 'outside', 'index.d.ts'), 'export declare const value: number\n')
    symlinkSync(join(parent, 'private.ts'), join(root, 'src/linked.ts'))
    mkdirSync(join(root, 'node_modules'))
    symlinkSync(join(parent, 'outside'), join(root, 'node_modules/outside'))
    write('src/probe.ts', "import { value } from './linked'\nimport * as out from 'outside'\n")
    const answer = navigationOver()('diagnostics', 'src/probe.ts', {
      sources: [...SOURCES, 'src/linked.ts', 'src/probe.ts']
    })
    expect(answer).toMatchObject({ diagnostics: [{ code: 2307 }, { code: 2307 }] })
    expect(JSON.stringify(answer)).not.toContain(parent)
  })

  it('reads a workspace package through the link its package manager made', () => {
    write('packages/ui/package.json', '{"name":"@app/ui","types":"index.ts"}')
    write('packages/ui/index.ts', 'export const theme = 1\n')
    write('src/probe.ts', "import { theme } from '@app/ui'\ntheme\n")
    mkdirSync(join(root, 'node_modules/@app'), { recursive: true })
    symlinkSync(join(root, 'packages/ui'), join(root, 'node_modules/@app/ui'))
    expect(
      navigationOver()('definition', 'src/probe.ts', {
        sources: [...SOURCES, 'packages/ui/index.ts', 'packages/ui/package.json', 'src/probe.ts'],
        at: 'theme\n'
      })
    ).toMatchObject({ locations: [{ origin: 'source', relativePath: 'packages/ui/index.ts' }] })
  })
})

describe('project files', () => {
  it('works without one, and says when a document is outside the one it used', () => {
    write('tools/run.ts', "import { build } from '../src/lib'\nbuild()\n")
    const outside = navigationOver()('definition', 'tools/run.ts', {
      sources: [...SOURCES, 'tools/run.ts'],
      at: 'build()'
    })
    expect(outside).toMatchObject({
      configuration: 'tsconfig.json',
      partial: ['outside_configuration'],
      locations: [{ relativePath: 'src/lib.ts' }]
    })
    const inferred = navigationOver()('definition', 'tools/run.ts', {
      sources: ['src/app.ts', 'src/lib.ts', 'tools/run.ts'],
      at: 'build()'
    })
    expect(inferred).toMatchObject({
      configuration: null,
      partial: [],
      locations: [{ relativePath: 'src/lib.ts' }]
    })
  })

  it('leaves a document to the project that covers it when its own only refers to others', () => {
    const settings = (more: object) =>
      JSON.stringify({ compilerOptions: { strict: true, types: [] }, ...more })
    write('tsconfig.json', '{"files":[],"references":[{"path":"./tools"},{"path":"./all.json"}]}')
    write('tools/tsconfig.json', settings({ include: ['*.ts'] }))
    // It refers back to the start as well, which must end.
    write('all.json', '{"files":[],"references":[{"path":"."},{"path":"./app.json"}]}')
    write(
      'app.json',
      settings({
        compilerOptions: { strict: true, types: [], paths: { '@/*': ['./src/*'] } },
        include: ['src']
      })
    )
    write('src/app.ts', APP.replace('./lib', '@/lib'))
    write('tools/run.ts', 'export const count: string = 1\n')
    write('other.ts', 'export const other = 1\n')
    const sources = [
      'all.json',
      'app.json',
      'other.ts',
      'tools/run.ts',
      'tools/tsconfig.json',
      ...SOURCES
    ]
    const ask = navigationOver()
    expect(ask('diagnostics', 'src/app.ts', { sources })).toMatchObject({
      configuration: 'app.json',
      partial: [],
      diagnostics: [{ code: 2322 }]
    })
    expect(ask('references', 'src/lib.ts', { at: 'build()' })).toMatchObject({
      locations: expect.arrayContaining([expect.objectContaining({ relativePath: 'src/app.ts' })])
    })
    expect(ask('diagnostics', 'tools/run.ts')).toMatchObject({
      configuration: 'tools/tsconfig.json',
      partial: [],
      diagnostics: [{ code: 2322 }]
    })
    expect(ask('diagnostics', 'other.ts')).toMatchObject({
      configuration: 'tsconfig.json',
      partial: ['outside_configuration']
    })
    // The next question goes by the settings as they are then.
    write('app.json', settings({ include: ['nothing'] }))
    write('all.json', '{"files":["src/app.ts"]}')
    expect(ask('definition', 'src/app.ts', { at: 'build()' })).toMatchObject({
      configuration: 'all.json',
      partial: ['unresolved_imports']
    })
  })

  it('refuses a named one it cannot read and reports one it cannot parse', () => {
    expect(
      navigationOver('app/tsconfig.json')('diagnostics', 'src/app.ts', { sources: SOURCES })
    ).toEqual({ status: 'unavailable', reason: 'configuration_unavailable' })
    write('tsconfig.json', '{ "compilerOptions": { "strict": "sometimes" } }')
    expect(navigationOver()('diagnostics', 'src/app.ts', { sources: SOURCES })).toMatchObject({
      status: 'ok',
      partial: expect.arrayContaining(['configuration_errors'])
    })
  })

  it('finds a file that appeared after an import of it failed', () => {
    const ask = navigationOver()
    write('src/probe.ts', "import { late } from './late'\nlate\n")
    const sources = [...SOURCES, 'src/probe.ts']
    expect(ask('diagnostics', 'src/probe.ts', { sources })).toMatchObject({
      diagnostics: [{ code: 2307 }],
      partial: ['unresolved_imports']
    })
    write('src/late.ts', 'export const late = 1\n')
    expect(
      ask('diagnostics', 'src/probe.ts', { sources: [...sources, 'src/late.ts'] })
    ).toMatchObject({ diagnostics: [], partial: [] })
  })

  it('finds a deleted file again once it is back, though Git listed it throughout', () => {
    const ask = navigationOver()
    rmSync(join(root, 'src/lib.ts'))
    expect(ask('diagnostics', 'src/app.ts', { sources: SOURCES })).toMatchObject({
      diagnostics: [{ code: 2307 }],
      partial: ['unresolved_imports']
    })
    write('src/lib.ts', LIB)
    expect(ask('diagnostics', 'src/app.ts')).toMatchObject({
      diagnostics: [{ code: 2322 }],
      partial: []
    })
  })

  it('says when a project file it should have read is not text', () => {
    writeFileSync(join(root, 'src/blob.ts'), Buffer.from([0xff, 0xfe, 0xff]))
    expect(
      navigationOver()('references', 'src/lib.ts', {
        sources: [...SOURCES, 'src/blob.ts'],
        at: 'build()'
      })
    ).toMatchObject({ status: 'ok', partial: ['unreadable_source'] })
  })
})
