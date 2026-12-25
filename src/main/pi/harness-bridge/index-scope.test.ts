import { expect, it } from 'vitest'
import { IndexScope, isInPart } from './index-scope'

it('goes from the whole workspace to smaller folders around a file, and then gives up', () => {
  const scope = new IndexScope()
  const path = 'src/main/chat/list/row.ts'
  const parts: (string | null)[] = []
  for (let part = scope.around(path); part !== null; part = scope.around(path)) {
    parts.push(part)
    scope.doesNotFit(part)
  }
  expect(parts).toEqual(['', 'src/main', 'src/main/chat', 'src/main/chat/list'])
  // A file elsewhere may still fit, and a message has no folder to go by.
  expect(scope.around('mobile/src/app.ts')).toBe('mobile/src')
  expect(scope.around('app.ts')).toBeNull()
  expect(scope.around(null)).toBeNull()
})

it('tells a folder from one whose name only starts the same', () => {
  expect(isInPart('src/main/app.ts', 'src/main')).toBe(true)
  expect(isInPart('src/mainland/app.ts', 'src/main')).toBe(false)
  expect(isInPart('README.md', '')).toBe(true)
})
