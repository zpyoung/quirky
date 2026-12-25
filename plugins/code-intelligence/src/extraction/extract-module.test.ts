import { expect, it } from 'vitest'
import { extractModule } from './extract-module'
import { moduleContract } from './module-contract'
import { moduleFactsSchema } from './module-facts'

function names(text: string): string[] {
  return extractModule(text, 'ts').symbols.map(({ name }) => name)
}

it('tells own, inherited and private members of a class apart', () => {
  const facts = extractModule(
    `export class Store extends Base {
      static shared = new Store()
      #cache = new Map()
      save(id: string): void {
        this.write(id)
        super.save(id)
      }
      private write(id: string) {}
    }`,
    'ts'
  )
  expect(moduleFactsSchema.parse(facts)).toEqual(facts)
  expect(facts.symbols.map(({ name, kind }) => [name, kind])).toEqual([
    ['Store', 'class'],
    ['Store.save', 'method'],
    ['Store.write', 'method'],
    ['Store.shared', 'property'],
    ['Store.#cache', 'property']
  ])
  expect(facts.symbols[0]!.base).toEqual({ to: 'global', members: ['Base'] })
  expect(facts.symbols.filter(({ sealed }) => sealed).map(({ name }) => name)).toEqual([
    'Store.write',
    'Store.#cache'
  ])
  expect(facts.calls.map(({ kind, owner, target }) => [kind, owner, target])).toEqual([
    ['new', 0, { to: 'symbol', symbol: 0, members: [] }],
    ['new', 0, { to: 'global', members: ['Map'] }],
    ['call', 1, { to: 'symbol', symbol: 0, members: ['write'], instance: true }],
    ['call', 1, { to: 'symbol', symbol: 0, members: ['save'], instance: true, inherited: true }]
  ])
})

it('places calls and exits in the branch they run in', () => {
  const facts = extractModule(
    `export async function save(input) {
      if (!input.id) {
        throw new Error('missing')
      }
      try {
        await send(input)
      } catch (error) {
        report(error)
        return null
      } finally {
        close()
      }
      return input.id
    }`,
    'ts'
  )
  expect(facts.guards.map(({ kind }) => kind)).toEqual(['if'])
  expect(facts.regions.map(({ kind, guard }) => [kind, guard])).toEqual([
    ['true', 0],
    ['try', null],
    ['catch', null],
    ['finally', null]
  ])
  expect(facts.calls.map(({ target, region }) => [target, region])).toEqual([
    [{ to: 'global', members: ['Error'] }, 0],
    [{ to: 'global', members: ['send'] }, 1],
    [{ to: 'global', members: ['report'] }, 2],
    [{ to: 'global', members: ['close'] }, 3]
  ])
  expect(facts.exits.map(({ kind, region }) => [kind, region])).toEqual([
    ['throw', 0],
    ['return', 2],
    ['return', null]
  ])
  expect(facts.effects.map(({ kind, region }) => [kind, region])).toEqual([['await', 1]])
})

it('reports writes that outlive a function and leaves its own variables out', () => {
  const facts = extractModule(
    `let count = 0
    const api = { run() {}, stop: halt }
    function halt() {}
    export function tick(state) {
      let own = 0
      own += 1
      count += 1
      state.done = true
      api.run = halt
      delete state.old
    }`,
    'ts'
  )
  expect(facts.effects.map(({ kind, target }) => [kind, target])).toEqual([
    ['write', { to: 'symbol', symbol: 0, members: [] }],
    ['write', { to: 'dynamic', reason: 'local_value', members: ['done'] }],
    ['write', { to: 'symbol', symbol: 1, members: ['run'] }],
    ['delete', { to: 'dynamic', reason: 'local_value', members: ['old'] }]
  ])
  expect(facts.symbols.filter(({ reassigned }) => reassigned).map(({ name }) => name)).toEqual([
    'count',
    'api.run'
  ])
  expect(facts.symbols.find(({ name }) => name === 'api.stop')?.alias).toEqual({
    to: 'symbol',
    symbol: facts.symbols.findIndex(({ name }) => name === 'halt'),
    members: []
  })
})

it('finds tests and says when only a name suggests one', () => {
  const facts = extractModule(
    `import { describe, it } from 'vitest'
    describe('store', () => {
      it.each([1])('keeps %s', () => {})
      it.extend({ page: () => {} })
    })
    test('loose', () => {})`,
    'ts'
  )
  const nameOf = (symbol: number | null) => symbol && facts.symbols[symbol]!.name
  expect(facts.tests.map((one) => [one.kind, one.owner, nameOf(one.body), one.certain])).toEqual([
    ['case', 0, '@describe>@call', true],
    ['suite', null, 0, true],
    ['case', null, '@test', false]
  ])
})

it('reads CommonJS exports and what require gives', () => {
  const facts = extractModule(
    `exports.run = void 0
    exports.run = run
    module.exports.limit = 5
    function run() {}
    const { readFile } = require('node:fs')`,
    'js'
  )
  expect(facts.commonJs).toBe(true)
  expect(facts.exports).toEqual([
    { kind: 'symbols', name: 'run', symbols: [0] },
    { kind: 'symbols', name: 'limit', symbols: [2] }
  ])
  expect(facts.imports.map(({ specifier, kind }) => [specifier, kind])).toEqual([
    ['node:fs', 'require']
  ])
  expect(facts.symbols[1]!.alias).toEqual({ to: 'import', import: 0, members: ['readFile'] })
  expect(facts.calls).toEqual([])
})

it('separates type imports, re-exports and imports only running the code can name', () => {
  const facts = extractModule(
    `import type { Row } from './row'
    export { list as all } from './list'
    export * from './more'
    export const page = async (name: string) => [await import('./page'), await import(name)]`,
    'ts'
  )
  expect(facts.imports.map(({ specifier, kind }) => [specifier, kind])).toEqual([
    ['./row', 'type'],
    ['./list', 'reexport'],
    ['./more', 'reexport'],
    ['./page', 'dynamic'],
    [null, 'dynamic']
  ])
  expect(facts.exports.slice(0, 2)).toEqual([
    { kind: 'reference', name: 'all', target: { to: 'import', import: 1, members: ['list'] } },
    { kind: 'star', import: 2 }
  ])
})

it('keeps names unique and counts lines from one', () => {
  expect(names('const run = () => {}\nitems.map((x) => x)\nitems.map((x) => x)')).toEqual([
    'run',
    '@map',
    '@map#2'
  ])
  expect(extractModule('\n  run()', 'ts').calls[0]!.range).toEqual([2, 2, 2, 7])
})

it('labels a file with recovered errors as partial and an unreadable one as failed', () => {
  expect(extractModule('const a = 1\nconst a = 2', 'ts').state).toBe('partial')
  const failed = extractModule('export function (', 'ts')
  expect([failed.state, failed.symbols]).toEqual(['failed', []])
})

it('never copies literals or bodies into the facts', () => {
  const facts = extractModule(
    `const token = 'sk-private-value'
    export const table = { 'a private sentence': () => 'sk-private-value' }
    if (token === 'sk-private-value') { send('sk-private-value', \`x \${token} y\`) }`,
    'ts'
  )
  expect(facts.calls).toHaveLength(1)
  expect(JSON.stringify(facts)).not.toMatch(/sk-private|sentence/)
})

it('changes a contract with what importers can see and with nothing else', () => {
  const contract = (text: string) => moduleContract(extractModule(text, 'ts'))
  const base = contract(
    `export function run(id: string, limit = 1) { return help(id) }
    function help(x: string) { return x }`
  )
  expect(base.symbols.map(({ name }) => name)).toEqual(['run'])
  expect(
    contract(
      `import { trim } from './trim'
      function help(x: string, y: number) { return trim(x) + y }
      export function run(id: string, limit = 2) { return help(id, limit) }`
    )
  ).toEqual(base)
  expect(contract('export function run(id: number, limit = 1) {}')).not.toEqual(base)
  expect(contract('export function run(id: string) {}')).not.toEqual(base)
})

/** Names whose signature another version of the same file changed. */
function changedSignatures(before: string, after: string): string[] {
  const [old, now] = [before, after].map(
    (text) => new Map(extractModule(text, 'ts').symbols.map((one) => [one.name, one.signature]))
  )
  return [...now!].filter(([name, signature]) => old!.get(name) !== signature).map(([name]) => name)
}

it.each([
  ['a comment', "interface A { a: 'x' }", "interface A {\n  // it's\n  a: 'x' /* one */\n}", []],
  ['line breaks', 'type A = Map<string, { a: B }>', 'type A = Map<\n  string,\n  { a: B }\n>', []],
  ['blanks in a literal', "type A = 'a b'", "type A = 'ab'", ['A']],
  ['what looks like a comment', "type A = '// a'", "type A = '// b'", ['A']],
  [
    'a comment between parameters',
    'function a(b: B, c: C) {}',
    'function a(b: B, /* d */ c: C) {}',
    []
  ]
])('tells a changed signature from %s', (_what, before, after, changed) => {
  expect(changedSignatures(before, after)).toEqual(changed)
})

it.each([
  ['an abstract member', 'abstract load(): string', ['A', 'A.load']],
  ['a member that a stand-in needs', 'load() {}', ['A', 'A.load']],
  ['an optional member', 'load?(): void', ['A.load']],
  ['a static member', 'static load() {}', ['A.load']],
  ['the first private member', 'private load() {}', ['A', 'A.load']],
  ['a constructor with parameters', 'constructor(size: number) {}', ['A', 'A.constructor']]
])('counts %s for the class only if other code has to follow', (_what, member, changed) => {
  const open = (more: string) => `abstract class A { save() {} ${more} }`
  expect(changedSignatures(open(''), open(member))).toEqual(changed)
})

it('asks no stand-in for a member of a class that only a subclass can stand in for', () => {
  const closed = (more: string) => `abstract class A { #size = 1; ${more} }`
  expect(changedSignatures(closed(''), closed('load() {}'))).toEqual(['A.load'])
  expect(changedSignatures(closed(''), closed('abstract load(): void'))).toEqual(['A', 'A.load'])
})

it('sees that a member became optional, read-only or protected', () => {
  const field = (modified: string) => `class A { #own = 1; ${modified}: string }`
  for (const modified of ['size?', 'readonly size', 'protected size']) {
    expect(changedSignatures(field('size'), field(modified))).toEqual(['A.size'])
  }
  expect(changedSignatures(field('size'), field('public size'))).toEqual([])
})

it('keeps what decides how a failed call ends', () => {
  const facts = extractModule(
    `export async function run(ids, operationId) {
      void log(ids)
      ready && start({ operationId })
      const kept = load().catch(() => null)
      each: for (const id of ids) {
        for (let at = 0; at < 3; at += 1) {
          if (await send(id)) break
          continue each
        }
      }
      await load().then(done, undefined)
    }`,
    'ts'
  )
  expect(moduleFactsSchema.parse(facts)).toEqual(facts)
  const labelled = facts.calls.map(({ target, dropped, onRejected, repeatKey }) => [
    target.members.at(-1),
    dropped,
    onRejected?.to,
    repeatKey
  ])
  expect(labelled).toEqual([
    ['log', true, undefined, undefined],
    ['start', true, undefined, 'operationId'],
    ['load', undefined, undefined, undefined],
    ['catch', undefined, 'symbol', undefined],
    ['send', undefined, undefined, undefined],
    ['load', undefined, undefined, undefined],
    ['then', undefined, undefined, undefined]
  ])
  expect(facts.jumps.map(({ kind, labelled: named }) => [kind, named])).toEqual([
    ['break', undefined],
    ['continue', true]
  ])
  expect(
    facts.guards.filter(({ kind }) => kind === 'loop').map(({ each, counted }) => [each, counted])
  ).toEqual([
    [true, undefined],
    [undefined, true]
  ])
})
