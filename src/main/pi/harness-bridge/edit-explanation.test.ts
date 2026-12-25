import { expect, it } from 'vitest'
import { explainEdits, type FileContents, type ObservedEdit } from './edit-explanation'

const contents = (text: string | null): FileContents => (text === null ? null : Buffer.from(text))
const edited = (
  id: string,
  [oldText, newText]: readonly [string, string],
  before: string | null,
  after: string | null,
  mayHaveFailed = false
): ObservedEdit => ({
  id,
  operation: { path: 'a.txt', edits: [{ oldText, newText }] },
  mayHaveFailed,
  before: contents(before),
  after: contents(after)
})
const wrote = (id: string, content: string, before: string | null): ObservedEdit => ({
  id,
  operation: { path: 'a.txt', content },
  mayHaveFailed: false,
  before: contents(before),
  after: contents(content)
})
function explain(
  edits: ObservedEdit[],
  first: string | null,
  last: string | null,
  seen: string[] = []
) {
  const found = explainEdits({
    edits,
    first: contents(first),
    last: contents(last),
    seen: seen.map(contents)
  })
  return 'reason' in found
    ? found.reason
    : found.steps.map(({ id, before, after }) => [id, before?.toString() ?? null, after.toString()])
}

it('puts overlapping calls in the order that leads to what the file holds', () => {
  // Both were read before either ran, and `b` ran first.
  const a = edited('a', ['two', '2'], 'one two', '1 2')
  const b = edited('b', ['one', '1'], 'one two', '1 two')
  expect(explain([a, b], 'one two', '1 2')).toEqual([
    ['b', 'one two', '1 two'],
    ['a', '1 two', '1 2']
  ])
})

it('refuses an order in which a call would have seen the file too early', () => {
  const a = edited('a', ['one', '1'], '1 2', '1 2')
  const b = edited('b', ['two', '2'], 'one two', '1 2')
  expect(explain([a, b], 'one two', '1 2')).toBe('unexplained')
})

it('lets a failed call have written or not, whichever explains the file', () => {
  const stopped = (after: string) => edited('a', ['one', '1'], 'one', after, true)
  expect(explain([stopped('one')], 'one', 'one')).toEqual([])
  expect(explain([stopped('1')], 'one', '1')).toEqual([['a', 'one', '1']])
  expect(explain([stopped('someone else')], 'one', 'someone else')).toBe('unexplained')
})

it('leaves out a write that changed nothing, but not one that never took effect', () => {
  expect(explain([wrote('a', 'same', 'same')], 'same', 'same')).toEqual([])
  expect(explain([{ ...wrote('a', 'new', 'old'), after: contents('old') }], 'old', 'old')).toBe(
    'unexplained'
  )
})

it('allows half-written contents, and calls anything else another writer', () => {
  const write = wrote('a', 'new contents', 'old')
  expect(explain([write], 'old', 'new contents', ['', 'new con'])).toEqual([
    ['a', 'old', 'new contents']
  ])
  const shorter = wrote('b', 'new', 'old contents')
  expect(explain([shorter], 'old contents', 'new', ['ned contents', 'new contents'])).toEqual([
    ['b', 'old contents', 'new']
  ])
  expect(explain([shorter], 'old contents', 'new', ['new contemns'])).toBe('other-writer')
  expect(explain([write], 'old', 'new contents', ['old, and saved by a person'])).toBe(
    'other-writer'
  )
})

it('explains nothing without the operation', () => {
  expect(explain([{ ...wrote('a', 'new', 'old'), operation: null }], 'old', 'new')).toBe(
    'unclear-request'
  )
})
