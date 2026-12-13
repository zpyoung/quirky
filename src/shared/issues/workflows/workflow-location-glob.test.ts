import { describe, expect, it } from 'vitest'
import { matchesLocationGlob } from './workflow-location-glob'

describe('matchesLocationGlob', () => {
  it.each([
    ['src/main/**', 'src/main/quirkyd/locks.ts', true],
    ['src/main/**', 'src/main/', true],
    ['src/main/**', 'src/mainframe/x.ts', false],
    ['src/*.ts', 'src/a.ts', true],
    ['src/*.ts', 'src/a/b.ts', false],
    ['src/*', 'src/', true],
    ['*', 'a/b', false],
    ['**', 'a/b/c', true],
    ['src/?.ts', 'src/a.ts', true],
    ['src/?.ts', 'src/ab.ts', false],
    ['src/?.ts', 'src//.ts', false],
    ['**/*.test.ts', 'a.test.ts', true],
    ['**/*.test.ts', 'src/a/b/c.test.ts', true],
    ['**/*.test.ts', 'src/a/b/c.ts', false],
    ['src/**/locks.ts', 'src/locks.ts', true],
    ['src/**/locks.ts', 'src/a/b/locks.ts', true],
    ['src/**/locks.ts', 'src/a/b/locks.tsx', false],
    ['src/**/locks.ts', 'srcx/locks.ts', false],
    ['a.b', 'a.b', true],
    ['a.b', 'axb', false],
    ['(a)+[b]', '(a)+[b]', true],
    ['./src/main/**', 'src/main/x.ts', true],
    ['src/main/**', './src/main/x.ts', true],
    ['', '', true],
    ['', 'a', false]
  ])('matches %j against %j as %s', (glob, path, expected) => {
    expect(matchesLocationGlob(glob, path)).toBe(expected)
  })

  it('finishes quickly on a glob built to defeat backtracking', () => {
    const glob = `${'*a'.repeat(20)}b`
    const path = 'a'.repeat(101)
    const started = performance.now()
    expect(matchesLocationGlob(glob, path)).toBe(false)
    expect(performance.now() - started).toBeLessThan(500)
  })

  it('finishes quickly on stacked double stars', () => {
    const glob = `${'**/'.repeat(20)}x`
    const path = `${'a/'.repeat(50)}y`
    const started = performance.now()
    expect(matchesLocationGlob(glob, path)).toBe(false)
    expect(performance.now() - started).toBeLessThan(500)
  })
})
