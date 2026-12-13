import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { create } from 'zustand'
import type { WorkflowHostSettings } from '../../../../shared/issues/workflows/workflow-run-types'
import {
  issueWorkflowsList,
  issueWorkflowsRunsList,
  issueWorkflowsSupported,
  type IssueWorkflowsListResult
} from '@/runtime/runtime-issue-workflows-client'
import {
  createIssueWorkflowsSlice,
  resetIssueWorkflowsSliceCoordinationForTests,
  type IssueWorkflowsSlice
} from './issue-workflows'

vi.mock('@/runtime/runtime-issue-workflows-client', () => ({
  issueWorkflowsSupported: vi.fn(),
  issueWorkflowsList: vi.fn(),
  issueWorkflowsRunsList: vi.fn()
}))

const TARGET = { project: 'project:p1' }
const SETTINGS: WorkflowHostSettings = {
  paused: false,
  hostMaxActive: 4,
  activeOnHost: 0,
  heldByPause: 0
}

function createStore() {
  return create<IssueWorkflowsSlice>()(createIssueWorkflowsSlice)
}

function listResult(): IssueWorkflowsListResult {
  return { workflows: [], settings: SETTINGS }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

beforeEach(() => {
  resetIssueWorkflowsSliceCoordinationForTests()
  vi.mocked(issueWorkflowsSupported).mockReset().mockResolvedValue(true)
  vi.mocked(issueWorkflowsList).mockReset().mockResolvedValue(listResult())
  vi.mocked(issueWorkflowsRunsList).mockReset().mockResolvedValue({ runs: [], recent: [] })
})

afterEach(() => {
  resetIssueWorkflowsSliceCoordinationForTests()
})

describe('issue workflows slice capability gate', () => {
  it('fetches nothing from a host without the capability and still settles as loaded', async () => {
    vi.mocked(issueWorkflowsSupported).mockResolvedValue(false)
    const store = createStore()

    const retained = store.getState().retainIssueWorkflowsTarget(TARGET, 'env-old')
    await vi.waitFor(() =>
      expect(store.getState().issueWorkflowsTargets[retained.key]?.loaded).toBe(true)
    )
    store.getState().applyIssueWorkflowsChanged('env-old', {
      projectKeys: ['project:p1'],
      revision: 2
    })
    await vi.waitFor(() => expect(issueWorkflowsSupported).toHaveBeenCalledTimes(2))

    expect(issueWorkflowsList).not.toHaveBeenCalled()
    expect(issueWorkflowsRunsList).not.toHaveBeenCalled()
    expect(store.getState().issueWorkflowsTargets[retained.key]?.supported).toBe(false)
    retained.release()
  })

  it('loads workflows, host settings and runs from a supporting host', async () => {
    vi.mocked(issueWorkflowsList).mockResolvedValue({
      workflows: [],
      settings: { ...SETTINGS, paused: true }
    })
    const store = createStore()

    const retained = store.getState().retainIssueWorkflowsTarget(TARGET, undefined)
    await vi.waitFor(() =>
      expect(store.getState().issueWorkflowsTargets[retained.key]?.loaded).toBe(true)
    )

    const state = store.getState().issueWorkflowsTargets[retained.key]
    expect(state?.supported).toBe(true)
    expect(state?.settings?.paused).toBe(true)
    expect(issueWorkflowsList).toHaveBeenCalledWith({ kind: 'local' }, { target: TARGET })
    expect(issueWorkflowsList).toHaveBeenCalledWith(
      { kind: 'local' },
      { target: TARGET, archived: true }
    )
    retained.release()
  })
})

describe('issue workflows slice load failures', () => {
  it('keeps support visible and surfaces the error when a fetch rejects', async () => {
    vi.mocked(issueWorkflowsList).mockRejectedValue(new Error('list exploded'))
    const store = createStore()

    const retained = store.getState().retainIssueWorkflowsTarget(TARGET, undefined)
    await vi.waitFor(() =>
      expect(store.getState().issueWorkflowsTargets[retained.key]?.loaded).toBe(true)
    )

    const state = store.getState().issueWorkflowsTargets[retained.key]
    expect(state?.supported).toBe(true)
    expect(state?.error).toBe('list exploded')
    expect(state?.loading).toBe(false)
    retained.release()
  })
})

describe('issue workflows slice refetch on issues changes', () => {
  it('turns events that arrive during a fetch into exactly one trailing refetch', async () => {
    const firstFetch = deferred<IssueWorkflowsListResult>()
    vi.mocked(issueWorkflowsList).mockImplementationOnce(() => firstFetch.promise)
    const store = createStore()

    const retained = store.getState().retainIssueWorkflowsTarget(TARGET, undefined)
    await vi.waitFor(() => expect(issueWorkflowsRunsList).toHaveBeenCalledTimes(1))
    store.getState().applyIssueWorkflowsChanged(null, { projectKeys: ['project:p1'], revision: 2 })
    store.getState().applyIssueWorkflowsChanged(null, { projectKeys: ['project:p1'], revision: 3 })
    firstFetch.resolve(listResult())

    await vi.waitFor(() =>
      expect(store.getState().issueWorkflowsTargets[retained.key]?.loaded).toBe(true)
    )
    await vi.waitFor(() => expect(issueWorkflowsRunsList).toHaveBeenCalledTimes(2))
    await Promise.resolve()
    expect(issueWorkflowsRunsList).toHaveBeenCalledTimes(2)
    retained.release()
  })

  it('ignores events for other projects and other environments', async () => {
    const store = createStore()
    const retained = store.getState().retainIssueWorkflowsTarget(TARGET, undefined)
    await vi.waitFor(() =>
      expect(store.getState().issueWorkflowsTargets[retained.key]?.loaded).toBe(true)
    )
    expect(issueWorkflowsRunsList).toHaveBeenCalledTimes(1)

    store.getState().applyIssueWorkflowsChanged(null, {
      projectKeys: ['project:other'],
      revision: 2
    })
    store.getState().applyIssueWorkflowsChanged('env-2', {
      projectKeys: ['project:p1'],
      revision: 3
    })
    await Promise.resolve()
    expect(issueWorkflowsRunsList).toHaveBeenCalledTimes(1)

    store.getState().applyIssueWorkflowsChanged(null, { projectKeys: ['project:p1'], revision: 4 })
    await vi.waitFor(() => expect(issueWorkflowsRunsList).toHaveBeenCalledTimes(2))
    retained.release()
  })

  it('stops refetching once the last holder releases', async () => {
    const store = createStore()
    const first = store.getState().retainIssueWorkflowsTarget(TARGET, undefined)
    const second = store.getState().retainIssueWorkflowsTarget(TARGET, undefined)
    await vi.waitFor(() =>
      expect(store.getState().issueWorkflowsTargets[first.key]?.loaded).toBe(true)
    )

    first.release()
    store.getState().applyIssueWorkflowsChanged(null, { projectKeys: ['project:p1'], revision: 2 })
    await vi.waitFor(() => expect(issueWorkflowsRunsList).toHaveBeenCalledTimes(2))

    second.release()
    store.getState().applyIssueWorkflowsChanged(null, { projectKeys: ['project:p1'], revision: 3 })
    await Promise.resolve()
    expect(issueWorkflowsRunsList).toHaveBeenCalledTimes(2)
  })
})
