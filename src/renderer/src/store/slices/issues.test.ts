import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { create } from 'zustand'
import type { IssueListResult } from '../../../../shared/issues/issue-types'
import {
  issuesLabelsList,
  issuesList,
  issuesSummary,
  issuesViewsList,
  probeIssuesHostMode
} from '@/runtime/runtime-issues-client'
import { createIssuesSlice, resetIssuesSliceCoordinationForTests, type IssuesSlice } from './issues'

vi.mock('@/runtime/runtime-issues-client', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('@/runtime/runtime-issues-client')),
  probeIssuesHostMode: vi.fn(),
  issuesList: vi.fn(),
  issuesSummary: vi.fn(),
  issuesLabelsList: vi.fn(),
  issuesViewsList: vi.fn(),
  issuesGet: vi.fn()
}))

const TARGET = { project: 'project:p1' }

function createIssuesStore() {
  return create<IssuesSlice>()(createIssuesSlice)
}

function listResult(projectKeys: string[]): IssueListResult {
  return { issues: [], revision: 1, projectKeys }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

beforeEach(() => {
  resetIssuesSliceCoordinationForTests()
  vi.stubGlobal('window', { api: { issues: { onChanged: vi.fn(() => () => {}) } } })
  vi.mocked(probeIssuesHostMode).mockReset().mockResolvedValue('issues')
  vi.mocked(issuesList)
    .mockReset()
    .mockResolvedValue(listResult(['project:p1']))
  vi.mocked(issuesSummary)
    .mockReset()
    .mockResolvedValue({
      revision: 1,
      perProject: [{ projectKey: 'project:p1', prefix: 'QRK', triageCount: 2, openCount: 3 }],
      lastConversion: null
    })
  vi.mocked(issuesLabelsList).mockReset().mockResolvedValue([])
  vi.mocked(issuesViewsList).mockReset().mockResolvedValue([])
})

afterEach(() => {
  resetIssuesSliceCoordinationForTests()
  vi.unstubAllGlobals()
})

describe('issues slice event-driven refresh', () => {
  it('turns events that arrive during a fetch into exactly one trailing refetch', async () => {
    const firstFetch = deferred<IssueListResult>()
    vi.mocked(issuesList).mockImplementationOnce(() => firstFetch.promise)
    const store = createIssuesStore()

    const retained = store.getState().retainIssuesTarget(TARGET, undefined, 'full')
    await vi.waitFor(() => expect(issuesList).toHaveBeenCalledTimes(1))

    store.getState().applyIssuesChanged(null, { projectKeys: ['project:p1'], revision: 2 })
    store.getState().applyIssuesChanged(null, { projectKeys: ['project:p1'], revision: 3 })
    firstFetch.resolve(listResult(['project:p1']))

    await vi.waitFor(() => expect(store.getState().issuesTargets[retained.key]?.loaded).toBe(true))
    await vi.waitFor(() => expect(issuesList).toHaveBeenCalledTimes(2))
    await Promise.resolve()
    expect(issuesList).toHaveBeenCalledTimes(2)
    retained.release()
  })

  it('ignores events for other projects and other environments', async () => {
    const store = createIssuesStore()
    const retained = store.getState().retainIssuesTarget(TARGET, undefined, 'full')
    await vi.waitFor(() => expect(store.getState().issuesTargets[retained.key]?.loaded).toBe(true))
    expect(issuesList).toHaveBeenCalledTimes(1)

    store.getState().applyIssuesChanged(null, { projectKeys: ['project:other'], revision: 2 })
    store.getState().applyIssuesChanged('env-2', { projectKeys: ['project:p1'], revision: 3 })
    await Promise.resolve()
    expect(issuesList).toHaveBeenCalledTimes(1)

    store.getState().applyIssuesChanged(null, { projectKeys: ['project:p1'], revision: 4 })
    await vi.waitFor(() => expect(issuesList).toHaveBeenCalledTimes(2))
    retained.release()
  })

  it('keeps the triage summary for a summary-only retention without listing issues', async () => {
    const store = createIssuesStore()
    const retained = store.getState().retainIssuesTarget(TARGET, undefined, 'summary')

    await vi.waitFor(() =>
      expect(
        store.getState().issuesTargets[retained.key]?.summary?.perProject[0]?.triageCount
      ).toBe(2)
    )
    expect(issuesList).not.toHaveBeenCalled()
    retained.release()
  })
})
