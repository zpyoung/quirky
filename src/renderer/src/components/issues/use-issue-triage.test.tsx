// @vitest-environment happy-dom

import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { IssueTriageResult } from '../../../../shared/issues/issue-types'

const clientMocks = vi.hoisted(() => ({
  issuesTriage: vi.fn(),
  issuesTriageSeen: vi.fn()
}))

vi.mock('@/runtime/runtime-issues-client', () => clientMocks)
vi.mock('@/store/slices/issues', () => ({
  issuesClientTarget: () => ({ kind: 'local' })
}))

import type { IssueTarget } from '@/runtime/runtime-issues-client'
import { useIssueTriage } from './use-issue-triage'

const target: IssueTarget = { workspace: 'w' }

function deferred(): {
  promise: Promise<IssueTriageResult>
  resolve: (value: IssueTriageResult) => void
} {
  let resolve: (value: IssueTriageResult) => void = () => undefined
  const promise = new Promise<IssueTriageResult>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

const emptyTriage: IssueTriageResult = { items: [], changedByAgents: [] }

describe('useIssueTriage', () => {
  beforeEach(() => {
    clientMocks.issuesTriage.mockReset()
    clientMocks.issuesTriageSeen.mockReset().mockResolvedValue(undefined)
  })

  it('runs one trailing load for any number of refreshes during an in-flight load', async () => {
    const first = deferred()
    const second = deferred()
    clientMocks.issuesTriage
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockResolvedValue(emptyTriage)

    const { result, rerender } = renderHook(
      ({ revision }) => useIssueTriage(target, undefined, revision),
      { initialProps: { revision: 1 } }
    )
    expect(clientMocks.issuesTriage).toHaveBeenCalledTimes(1)

    rerender({ revision: 2 })
    rerender({ revision: 3 })
    act(() => result.current.refresh())
    expect(clientMocks.issuesTriage).toHaveBeenCalledTimes(1)

    await act(async () => first.resolve(emptyTriage))
    expect(clientMocks.issuesTriage).toHaveBeenCalledTimes(2)

    await act(async () => second.resolve(emptyTriage))
    expect(clientMocks.issuesTriage).toHaveBeenCalledTimes(2)
  })
})
