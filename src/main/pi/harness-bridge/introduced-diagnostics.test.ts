import { expect, it } from 'vitest'
import type { LanguageDiagnostic } from '../../../shared/plugins/language-navigation'
import { splitByBaseline } from './introduced-diagnostics'

const TYPE = "Type 'number' is not assignable to type 'string'."

function checked(text: string, ...problems: [line: number, message: string][]) {
  const diagnostics = problems.map(([line, message]): LanguageDiagnostic => ({
    severity: 'error',
    code: 2322,
    message,
    range: { startLine: line, startColumn: 1, endLine: line, endColumn: 2 }
  }))
  return { text, diagnostics }
}
function split(...sides: Parameters<typeof splitByBaseline>) {
  const { introduced, existing } = splitByBaseline(...sides)
  const lines = (found: LanguageDiagnostic[]) => found.map(({ range }) => range.startLine)
  return { introduced: lines(introduced), existing: lines(existing) }
}

it('knows an older problem that moved, and picks out the new one with the same message', () => {
  const before = checked('old: string = 1\n', [1, TYPE])
  const now = checked('new: string = 2\n\n  old: string = 1\n', [1, TYPE], [3, TYPE])
  expect(split(now, before)).toEqual({ introduced: [1], existing: [3] })
})

it('takes a problem on a line that was rewritten for the older one, once', () => {
  const before = checked('a: string = 1', [1, TYPE])
  const now = checked('b: string = 1\nc: string = 1', [1, TYPE], [2, TYPE])
  expect(split(now, before)).toEqual({ introduced: [2], existing: [1] })
})

it('never takes a new problem for an older one that went away on a line that still stands', () => {
  const before = checked('a: string = one()', [1, TYPE])
  const now = checked('b: string = 1\na: string = one()', [1, TYPE])
  expect(split(now, before)).toEqual({ introduced: [1], existing: [] })
})

it('calls another message on the same line new', () => {
  const before = checked('a: string = 1', [1, TYPE])
  expect(split(checked('a: string = 1', [1, 'Cannot find name.']), before)).toEqual({
    introduced: [1],
    existing: []
  })
})
