import { expect, it } from 'vitest'
import { modifiedLineOf } from './use-diff-viewer-line-reveal'

const change = (original: [number, number], modified: [number, number]) => ({
  originalStartLineNumber: original[0],
  originalEndLineNumber: original[1],
  modifiedStartLineNumber: modified[0],
  modifiedEndLineNumber: modified[1]
})

it('follows a line of the original text into the modified one', () => {
  // Two lines added after line 2, lines 5 and 6 replaced by one, line 9 removed.
  const changes = [change([2, 0], [3, 4]), change([5, 6], [7, 7]), change([9, 9], [9, 0])]
  expect([1, 2, 3, 5, 6, 7, 9, 10].map((line) => modifiedLineOf(line, changes))).toEqual([
    1, 2, 5, 7, 7, 8, 9, 10
  ])
})

it('shows the first line when everything was removed', () => {
  expect(modifiedLineOf(4, [change([1, 8], [0, 0])])).toBe(1)
})
