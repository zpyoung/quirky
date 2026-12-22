import { describe, expect, it } from 'vitest'
import { getMobilePrEligibilityReadiness } from './mobile-open-pr-prefill'
import type { MobileGitStatusResult } from './mobile-git-status'

describe('getMobilePrEligibilityReadiness', () => {
  it('keeps readiness fields absent when git status is unknown', () => {
    expect(getMobilePrEligibilityReadiness(null)).toEqual({})
  })

  it('derives dirty and upstream readiness from git status', () => {
    const status = {
      entries: [{ path: 'a.ts' }],
      upstreamStatus: { hasUpstream: true, ahead: 2, behind: 1 }
    } as unknown as MobileGitStatusResult

    expect(getMobilePrEligibilityReadiness(status)).toEqual({
      hasUncommittedChanges: true,
      hasUpstream: true,
      ahead: 2,
      behind: 1
    })
  })
})
