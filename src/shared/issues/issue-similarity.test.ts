import { describe, expect, it } from 'vitest'
import { issuesLookDuplicate, normalizeIssueTitleTokens } from './issue-similarity'

const noLocation = null

describe('normalizeIssueTitleTokens', () => {
  it('drops stopwords and strips a trailing s from longer tokens', () => {
    expect([...normalizeIssueTitleTokens('Remote install lock flakes on the first pair')]).toEqual([
      'remote',
      'install',
      'lock',
      'flake',
      'first',
      'pair'
    ])
  })
})

describe('issuesLookDuplicate', () => {
  it('matches a title that contains the other with extra words', () => {
    expect(
      issuesLookDuplicate(
        { title: 'Remote install lock flake', location: noLocation },
        { title: 'Remote install lock flakes on first pair', location: noLocation }
      )
    ).toBe(true)
  })

  it('does not match unrelated titles', () => {
    expect(
      issuesLookDuplicate(
        { title: 'Reattach quarantine armed on 1 of 4 PTY-swap paths', location: noLocation },
        { title: 'Evaluate focused handoffs', location: noLocation }
      )
    ).toBe(false)
  })

  it('matches the same path and line regardless of title', () => {
    expect(
      issuesLookDuplicate(
        { title: 'Crash on resize', location: { path: 'src/a.ts', line: 10 } },
        { title: 'Something else entirely', location: { path: 'src/a.ts', line: 10 } }
      )
    ).toBe(true)
  })

  it('does not match the same path on different or missing lines', () => {
    const a = { title: 'Crash on resize', location: { path: 'src/a.ts', line: 10 } }
    expect(
      issuesLookDuplicate(a, {
        title: 'Something else entirely',
        location: { path: 'src/a.ts', line: 11 }
      })
    ).toBe(false)
    expect(
      issuesLookDuplicate(a, { title: 'Something else entirely', location: { path: 'src/a.ts' } })
    ).toBe(false)
  })
})
