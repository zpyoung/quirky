import { expect, it } from 'vitest'
import { KNOWLEDGE_LIMITS } from '../../../shared/project-knowledge/project-knowledge'
import type { StoredKnowledge } from './knowledge-records'
import { boundedKnowledge, relevantKnowledge } from './knowledge-selection'

const entry = (id: string, more: Partial<StoredKnowledge> = {}): StoredKnowledge => ({
  id,
  revision: 1,
  status: 'active',
  basis: 'approved',
  kind: 'guidance',
  text: `text of ${id}`,
  scope: { paths: [], symbols: [] },
  confidence: 'medium',
  conditions: [],
  origin: { by: 'person', at: 1, sessionId: 'chat-1', workspaceId: 'folder:one' },
  confirmations: [],
  conflicts: [],
  ...more
})
const FOCUS = {
  words: ['fix', 'retries', 'of', 'the', 'importer'],
  files: ['src/import/retry.ts'],
  symbols: ['retryImport']
}
const ids = (entries: readonly StoredKnowledge[], goal: string | null = null) =>
  relevantKnowledge(entries, FOCUS, goal).map((each) => each.entry.id)

it('ranks a changed symbol over a changed file over the words of the objective', () => {
  const entries = [
    entry('words', { text: 'The importer retries twice.' }),
    entry('file', { scope: { paths: ['src/import'], symbols: [] } }),
    entry('symbol', { scope: { paths: [], symbols: ['retryImport'] } }),
    entry('taste', { kind: 'preference' }),
    entry('one-word', { text: 'The importer has a logo.' }),
    entry('elsewhere', { scope: { paths: ['src/export/**'], symbols: ['retryImports'] } }),
    entry('rejected', { status: 'rejected', scope: { paths: [], symbols: ['retryImport'] } })
  ]
  expect(ids(entries)).toEqual(['symbol', 'file', 'words', 'taste'])
})

it('reads the goal beside the last message', () => {
  const entries = [entry('goal', { text: 'Invoices are rounded per line.' })]
  expect(ids(entries)).toEqual([])
  expect(ids(entries, 'Invoices must be rounded right')).toEqual(['goal'])
})

it('puts what a person approved before what is only as relevant', () => {
  const scope = { paths: [], symbols: ['retryImport'] }
  expect(
    ids([
      entry('a-checked', { scope, basis: 'verified', confidence: 'high' }),
      entry('b-approved', { scope, confidence: 'low' })
    ])
  ).toEqual(['b-approved', 'a-checked'])
})

it('keeps what the last request held, below everything that fits the work now', () => {
  const scope = { paths: ['src/import'], symbols: [] }
  const entries = [
    entry('a-fits', { scope }),
    entry('b-sent', { scope }),
    entry('c-sent-before', { scope: { paths: ['src/export'], symbols: [] } }),
    entry('d-elsewhere', { scope: { paths: ['src/export'], symbols: [] } }),
    entry('e-rejected', { status: 'rejected', scope })
  ]
  const sent = new Set(['b-sent', 'c-sent-before', 'e-rejected'])
  expect(relevantKnowledge(entries, FOCUS, null, sent).map((each) => each.entry.id)).toEqual([
    'b-sent',
    'a-fits',
    'c-sent-before'
  ])
})

it('takes no more than a few, and passes over one too large for the rest', () => {
  const of = (tokens: number[]) =>
    boundedKnowledge(
      tokens.map((size, index) => ({ entry: entry(`${index}`, { text: 'x'.repeat(size) }) })),
      (text) => text.length
    ).map((each) => each.entry.id)
  const { selected, selectedTokens } = KNOWLEDGE_LIMITS
  expect(of(Array.from({ length: selected + 3 }, () => 1))).toHaveLength(selected)
  expect(of([selectedTokens - 10, 20, 10])).toEqual(['0', '2'])
})
