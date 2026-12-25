import { describe, expect, it } from 'vitest'
import type { PRInfo } from '../../../../src/shared/github/pull-request-types'
import { mobilePrMergeBlockers } from './mobile-pr-merge-gates'

const pr: PRInfo = {
  number: 38,
  title: 'Dependent change',
  state: 'open',
  url: 'https://github.com/acme/widgets/pull/38',
  checksStatus: 'success',
  updatedAt: '2026-01-01T00:00:00Z',
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  baseRefName: 'feature/parent'
}

describe('mobilePrMergeBlockers', () => {
  it('blocks a merge into another open PR, and only when the host names that PR', () => {
    const mergeDependency = { number: 37, headRefName: 'feature/parent' }
    expect(mobilePrMergeBlockers({ ...pr, mergeDependency })).toEqual(['Waiting for #37'])
    expect(mobilePrMergeBlockers(pr)).toEqual([])
  })
})
