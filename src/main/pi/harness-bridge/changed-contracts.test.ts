import { expect, it } from 'vitest'
import { changedContracts, type ModuleOutline } from './changed-contracts'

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
  changedContracts(PATH, before, after, text).map(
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
