import { expect, it } from 'vitest'
import { changedContracts, dropsModule, type ModuleOutline } from './changed-contracts'

const PATH = 'src/store.ts'
type Declared = ModuleOutline['symbols'][number]
const symbol = (name: string, line: number, signature: string, more: Partial<Declared> = {}) => ({
  name,
  kind: 'function',
  signature,
  digest: `${signature} text`,
  range: [line, 0, line, 10] satisfies Declared['range'],
  ...more
})
const own = (name: string) => ({ name, target: { to: 'symbol', path: PATH, symbol: name } })
const BEFORE: ModuleOutline = {
  symbols: [symbol('save', 1, 'one'), symbol('load', 2, 'one'), symbol('trim', 3, 'one')],
  exports: [own('save'), own('load')]
}
const changes = (after: ModuleOutline, text: string | null = null, before = BEFORE) =>
  changedContracts(PATH, before, after, text).changes.map(
    ({ symbol: name, change, exported }) => `${name} ${change}${exported ? '' : ' inside'}`
  )

it('tells another signature from other code behind the same one', () => {
  expect(
    changes({
      ...BEFORE,
      symbols: [
        symbol('save', 1, 'two'),
        symbol('load', 2, 'one', { digest: 'other text' }),
        symbol('trim', 3, 'one', { digest: 'other text' })
      ]
    })
  ).toEqual(['save signature', 'load body', 'trim body inside'])
  expect(changes(BEFORE)).toEqual([])
})

it('counts a name that is no longer exported as removed, and a new private one as nothing', () => {
  expect(
    changes({
      symbols: [...BEFORE.symbols.slice(1), symbol('added', 4, 'one')],
      exports: []
    })
  ).toEqual(['load removed', 'save removed'])
})

it('says a removed class or a changed member once', () => {
  const members = [
    symbol('Store', 1, 'one', { kind: 'class' }),
    symbol('Store.save', 2, 'one', { kind: 'method' })
  ]
  const before = { symbols: members, exports: [own('Store')] }
  expect(changes({ symbols: [], exports: [] }, null, before)).toEqual(['Store removed'])
  expect(
    changes(
      {
        symbols: [
          { ...symbol('Store', 1, 'one', { kind: 'class' }), digest: 'other text' },
          symbol('Store.save', 2, 'two', { kind: 'method' })
        ],
        exports: before.exports
      },
      null,
      before
    )
  ).toEqual(['Store.save signature'])
})

it('goes on to exports that use a changed type, not to those with a longer name of it', () => {
  const type = (signature: string) => symbol('Store', 1, signature, { kind: 'interface' })
  const users = [symbol('open', 2, 'one'), symbol('close', 3, 'one'), symbol('hidden', 4, 'one')]
  const exports = [own('Store'), own('open'), own('close')]
  const text = [
    'export interface Store {}',
    'export function open(): Store {}',
    'export function close(store: StoreList) {}',
    'function hidden(): Store {}'
  ].join('\n')
  expect(
    changes({ symbols: [type('two'), ...users], exports }, text, {
      symbols: [type('one'), ...users],
      exports
    })
  ).toEqual(['Store signature', 'open through'])
})

/** `lines` as a file whose only edit is in the first one. Those with `export` are exported. */
function changeOfFirst(...lines: [kind: string, text: string][]) {
  const outline = (first: string): ModuleOutline => ({
    symbols: lines.map(([kind, text], at) =>
      symbol(
        /(\w+)[^\w]/.exec(text.replace(/^(export )?\w+ /, ''))?.[1] ?? '',
        at + 1,
        at ? 'one' : first,
        {
          kind
        }
      )
    ),
    exports: lines.flatMap(([, text]) => {
      const name = /^export \w+ (\w+)/.exec(text)?.[1]
      return name ? [own(name)] : []
    })
  })
  const text = lines.map(([, line]) => line).join('\n')
  const { changes: found, inferring } = changedContracts(PATH, outline('one'), outline('two'), text)
  return { found: found.map(({ symbol: name, change }) => `${name} ${change}`), inferring }
}

it('follows a changed type through others of its file, exported or not, until nothing names it', () => {
  expect(
    changeOfFirst(
      ['interface', 'export interface Inner { size: string }'],
      ['type', 'type Middle = { inner: Inner; next: Outer | null }'],
      ['interface', 'export interface Outer { middle: Middle }'],
      ['function', 'export function measure(outer: Outer) {}'],
      ['function', 'export function other(outer: OuterList) {}']
    )
  ).toEqual({ found: ['Inner signature', 'Outer through', 'measure through'], inferring: [] })
})

it('follows a changed value into types made of it, and names code that may infer its type', () => {
  expect(
    changeOfFirst(
      ['variable', 'const part = object({ size: text })'],
      ['variable', 'const whole = object({ part })'],
      ['type', 'export type Whole = Infer<typeof whole>'],
      ['function', 'export function take(whole: Whole) {}'],
      ['function', 'export function parse(text: string) { return part.parse(text) }']
    )
  ).toEqual({
    found: ['part signature', 'Whole through', 'take through'],
    inferring: ['parse']
  })
})

it('leaves a changed exported function to the index, which follows its calls', () => {
  expect(
    changeOfFirst(
      ['function', 'export function load(): string {}'],
      ['function', 'export function loadAll() { return [load()] }']
    )
  ).toEqual({ found: ['load signature'], inferring: [] })
})

it('takes a private member for no contract, and one that turns private for a removed one', () => {
  const store = symbol('Store', 1, 'one', { kind: 'class' })
  const member = (signature: string, sealed: boolean) =>
    symbol('Store.save', 2, signature, { kind: 'method', ...(sealed ? { sealed } : {}) })
  const outline = (one: Declared): ModuleOutline => ({
    symbols: [store, one, symbol('open', 3, 'one')],
    exports: [own('Store'), own('open')]
  })
  const text = 'export class Store {\n  save() {} }\nexport function open(): Store {}'
  expect(changes(outline(member('two', true)), text, outline(member('one', true)))).toEqual([
    'Store.save signature inside'
  ])
  expect(changes(outline(member('two', true)), text, outline(member('one', false)))).toEqual([
    'Store.save removed',
    'open through'
  ])
})

it('says nothing of a type whose signature is the same, since only its layout changed', () => {
  const type = (digest: string) => ({
    symbols: [symbol('Store', 1, 'one', { kind: 'interface', digest })],
    exports: [own('Store')]
  })
  expect(changes(type('with a comment'), 'export interface Store {}', type('without'))).toEqual([])
})

it('sees that a file gets a name from another module, and minds no new import', () => {
  const file = "import { trim } from './text'\nexport * from './disk'\n"
  expect(dropsModule(file, `import './setup'\n${file}`)).toBe(false)
  expect(dropsModule(file, file.replace('disk', 'cloud'))).toBe(true)
})
