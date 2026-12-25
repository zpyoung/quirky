import { expect, it } from 'vitest'
import { applyEditOperation, readEditOperation } from './edit-operation'

const BOM = '\uFEFF'
const apply = (before: string, ...edits: { oldText: string; newText: string }[]) =>
  applyEditOperation({ path: 'a.txt', edits }, Buffer.from(before))?.toString('utf8') ?? null

it.each([
  ['a list', { edits: [{ oldText: 'a', newText: 'b' }] }],
  ['one replacement', { edits: { oldText: 'a', newText: 'b' } }],
  ['a list as text', { edits: '[{"oldText":"a","newText":"b"}]' }],
  ['the older fields', { oldText: 'a', newText: 'b' }]
])('reads an edit given as %s', (_form, args) => {
  expect(readEditOperation('edit', { path: 'a.txt', ...args })).toEqual({
    path: 'a.txt',
    edits: [{ oldText: 'a', newText: 'b' }]
  })
})

it.each([
  ['edit', { path: 'a.txt', edits: 'not a list' }],
  ['edit', { path: 'a.txt', edits: [] }],
  ['edit', { edits: [{ oldText: 'a', newText: 'b' }] }],
  ['write', { path: 'a.txt' }]
] as const)('gives no %s it can’t be sure of', (tool, args) => {
  expect(readEditOperation(tool, args)).toBeNull()
})

it('keeps the byte order mark and every line ending outside the replaced text', () => {
  expect(
    apply(`${BOM}one\r\ntwo\r\nthree\nfour`, { oldText: 'two\n', newText: 'TWO\nMORE\n' })
  ).toBe(`${BOM}one\r\nTWO\r\nMORE\r\nthree\nfour`)
  expect(apply('one\rtwo\rthree', { oldText: 'two', newText: 'a\nb' })).toBe('one\ra\rb\rthree')
  expect(apply('one\r\ntwo\nthree', { oldText: 'two\nthree', newText: '2\n3' })).toBe('one\r\n2\n3')
})

it('matches every replacement in the original text, whatever their order', () => {
  expect(
    apply(
      'one two three',
      { oldText: 'three', newText: 'one' },
      { oldText: 'one', newText: 'three' }
    )
  ).toBe('three two one')
})

it.each([
  ['is not there', 'one', [{ oldText: 'two', newText: 'x' }]],
  ['is there twice', 'one one', [{ oldText: 'one', newText: 'x' }]],
  ['is empty', 'one', [{ oldText: '', newText: 'x' }]],
  [
    'overlaps another',
    'one two',
    [
      { oldText: 'one t', newText: 'x' },
      { oldText: 'two', newText: 'y' }
    ]
  ]
])('does nothing when the text to replace %s', (_case, before, edits) => {
  expect(apply(before, ...edits)).toBeNull()
})

it('edits no missing file and nothing that isn’t UTF-8 text', () => {
  const operation = { path: 'a.txt', edits: [{ oldText: 'a', newText: 'b' }] }
  expect(applyEditOperation(operation, null)).toBeNull()
  expect(applyEditOperation(operation, Buffer.from([0x61, 0xff]))).toBeNull()
  expect(applyEditOperation({ path: 'a.txt', content: 'new\r\n' }, null)).toEqual(
    Buffer.from('new\r\n')
  )
})
