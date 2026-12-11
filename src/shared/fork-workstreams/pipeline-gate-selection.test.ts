import { describe, expect, it } from 'vitest'
import { selectGate, type GateSelectionInput } from './pipeline-gate-selection'

function input(overrides: Partial<GateSelectionInput> = {}): GateSelectionInput {
  return {
    build: 'pnpm build',
    targetedTest: 'pnpm vitest run',
    testGlob: '**/*.test.ts',
    acceptance: [],
    ownedScope: [],
    changedPaths: [],
    testFilesAtHead: [],
    grepHits: () => [],
    ...overrides
  }
}

function hitsFrom(table: Record<string, string[]>): (token: string) => string[] {
  return (token) => table[token] ?? []
}

describe('selectGate', () => {
  it('orders build, then acceptance in task order with exact duplicates removed', () => {
    const { commands } = selectGate(
      input({
        acceptance: [
          ['pnpm lint', 'pnpm build'],
          ['pnpm lint', 'pnpm check']
        ]
      })
    )
    expect(commands).toEqual(['pnpm build', 'pnpm lint', 'pnpm check'])
  })

  it('skips a null build', () => {
    expect(selectGate(input({ build: null, acceptance: [['a']] })).commands).toEqual(['a'])
  })

  it('runs one targeted command over the sorted, deduplicated union of owned and guarded tests', () => {
    const result = selectGate(
      input({
        ownedScope: ['src/z.test.ts', 'src/a.ts'],
        changedPaths: ['src/a.ts'],
        testFilesAtHead: ['src/z.test.ts', 'src/m.test.ts', 'src/B.test.ts'],
        grepHits: hitsFrom({ a: ['src/m.test.ts', 'src/z.test.ts'], 'src/a.ts': ['src/B.test.ts'] })
      })
    )
    expect(result.commands).toEqual([
      'pnpm build',
      'pnpm vitest run src/B.test.ts src/m.test.ts src/z.test.ts'
    ])
    expect(result.unguarded).toEqual([])
  })

  it('derives the path, second component (3+ parts) and stem tokens', () => {
    const asked: string[] = []
    selectGate(
      input({
        changedPaths: ['src/main/foo.ts', 'lib/bar.py', 'README.md'],
        grepHits: (token) => {
          asked.push(token)
          return []
        }
      })
    )
    expect(asked).toEqual(['src/main/foo.ts', 'main', 'foo', 'lib/bar.py', 'bar', 'README.md'])
  })

  it('omits the stem for index and __init__ files', () => {
    const asked: string[] = []
    selectGate(
      input({
        changedPaths: ['index.ts', 'pkg/__init__.py'],
        grepHits: (token) => {
          asked.push(token)
          return []
        }
      })
    )
    expect(asked).toEqual(['index.ts', 'pkg/__init__.py'])
  })

  it('ignores grep hits that are not test files at head', () => {
    const result = selectGate(
      input({
        changedPaths: ['src/a.ts'],
        testFilesAtHead: ['src/a.test.ts'],
        grepHits: hitsFrom({ a: ['src/a.ts', 'src/gone.test.ts'] })
      })
    )
    expect(result.commands).toEqual(['pnpm build'])
    expect(result.unguarded).toEqual(['src/a.ts'])
  })

  it('reports non-test paths as unguarded when there are no test files', () => {
    const result = selectGate(input({ changedPaths: ['src/a.ts', 'src/b.test.ts'] }))
    expect(result.commands).toEqual(['pnpm build'])
    expect(result.unguarded).toEqual(['src/a.ts'])
  })

  it('emits no targeted command when targetedTest is null', () => {
    const result = selectGate(
      input({
        targetedTest: null,
        ownedScope: ['src/a.test.ts'],
        testFilesAtHead: ['src/a.test.ts']
      })
    )
    expect(result.commands).toEqual(['pnpm build'])
  })

  it('emits no targeted command when testGlob is null', () => {
    const result = selectGate(
      input({
        testGlob: null,
        ownedScope: ['src/a.test.ts'],
        testFilesAtHead: ['src/a.test.ts'],
        changedPaths: ['src/a.ts']
      })
    )
    expect(result.commands).toEqual(['pnpm build'])
    expect(result.unguarded).toEqual(['src/a.ts'])
  })

  it('supports **, *, ? and {a,b} in the test glob', () => {
    const files = ['src/x/a.spec.ts', 'a.spec.js', 'src/ab.spec.ts', 'src/a.spec.py']
    const result = selectGate(
      input({
        testGlob: '**/?.spec.{ts,js}',
        ownedScope: files,
        testFilesAtHead: files
      })
    )
    expect(result.commands).toEqual(['pnpm build', 'pnpm vitest run a.spec.js src/x/a.spec.ts'])
  })

  it('does not let a single * cross directories', () => {
    const result = selectGate(
      input({
        testGlob: 'tests/*.test.ts',
        ownedScope: ['tests/a.test.ts', 'tests/deep/b.test.ts'],
        testFilesAtHead: ['tests/a.test.ts', 'tests/deep/b.test.ts']
      })
    )
    expect(result.commands).toEqual(['pnpm build', 'pnpm vitest run tests/a.test.ts'])
  })

  it('emits each unusual test path as a single quoted shell word', () => {
    const files = [
      'src/a$(touch pwned).test.ts',
      'src/b`id`.test.ts',
      'src/c d.test.ts',
      "src/e'f.test.ts",
      'src/plain.test.ts'
    ]
    const result = selectGate(input({ ownedScope: files, testFilesAtHead: files }))
    expect(result.commands).toEqual([
      'pnpm build',
      [
        'pnpm vitest run',
        "'src/a$(touch pwned).test.ts'",
        "'src/b`id`.test.ts'",
        "'src/c d.test.ts'",
        `'src/e'"'"'f.test.ts'`,
        'src/plain.test.ts'
      ].join(' ')
    ])
  })
})
