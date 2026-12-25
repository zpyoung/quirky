import { expect, it } from 'vitest'
import { extractModule } from './extract-module'

const code = (text: string) => extractModule(text, 'tsx').code

it.each([
  ['comments and brackets', '// why\nconst a = (1)', 'const   a = 1'],
  ['types', 'const a = f(b as string, c!)', 'const a = f(b, c)'],
  ['type imports', "import type { A } from './a'\nexport interface B {}\nf()", 'f()'],
  ['layout of markup', '<a>\n  hi\n  there</a>', '<a>hi there</a>']
])('gives code that differs in %s one digest', (_what, one, other) => {
  expect(code(one)).toBe(code(other))
})

it.each([
  ['an operator', 'f(a?.b)', 'f(a.b)'],
  ['a literal', 'f(`a${b}`)', 'f(`c${b}`)'],
  ['a large number', 'f(10n)', 'f(11n)'],
  ['a space that shows', '<a> <b/></a>', '<a><b/></a>'],
  ['a default', 'function f(a = 1) {}', 'function f(a = 2) {}'],
  ['async', 'async function f() {}', 'function f() {}']
])('tells code apart that differs in %s', (_what, one, other) => {
  expect(code(one)).not.toBe(code(other))
})

it('gives an inverted condition the same digest and the opposite sign', () => {
  const guards = extractModule(
    'if (n >= 2) a()\nif (n < 2) b()\nif (!(n < 2)) c()\nif (n < 3) d()',
    'ts'
  ).guards.map(({ condition: { digest, negated } }) => [digest, negated === true])
  const [below] = guards[1]!
  expect(guards.slice(0, 3)).toEqual([
    [below, true],
    [below, false],
    [below, true]
  ])
  expect(guards[3]![0]).not.toBe(below)
})

it('reads the numbers constants hold and what conditions compare', () => {
  const facts = extractModule(
    `const LIMITS = { tries: 2, wait: 5 * 1000 } as const
    let used = 0
    export function again(state) {
      used += 1
      return used < LIMITS.tries && state.status === 'failed'
    }`,
    'ts'
  )
  expect(facts.symbols[0]!.numbers).toEqual({ tries: 2, wait: 5000 })
  const { condition } = facts.exits[0]!
  expect(condition?.join).toBe('all')
  expect(condition?.terms).toMatchObject([
    {
      op: '<',
      left: { is: 'name', label: 'used' },
      right: { is: 'name', label: 'LIMITS.tries' }
    },
    { op: '===', left: { is: 'name', label: 'state.status' }, right: { is: 'text' } }
  ])
  expect(JSON.stringify(facts)).not.toContain('failed')
})
