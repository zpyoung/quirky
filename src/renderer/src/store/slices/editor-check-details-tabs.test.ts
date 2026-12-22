import { createStore, type StoreApi } from 'zustand/vanilla'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createEditorSlice } from './editor'
import { createEditorTabsStore } from './editor-slice-test-harness'
import { openRepoFile } from './editor-tab-fixture'
import type { AppState } from '../types'

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))
vi.mock('@/runtime/close-mirrored-editor-tab', () => ({ notifyHostOfMirroredEditorClose: vi.fn() }))

const loadGitLabJobLogDetailsMock = vi.hoisted(() => vi.fn())
vi.mock('@/runtime/gitlab-job-trace-client', () => ({
  loadGitLabJobLogDetails: loadGitLabJobLogDetailsMock
}))

const failed = { status: 'completed' as const, conclusion: 'failure' as const, url: null }
const githubCheck = { name: 'verify', ...failed, checkRunId: 42 }
const gitlabCheck = (gitlabJobId: number) => ({ name: 'test: unit', ...failed, gitlabJobId })
const TAB_ID = 'wt-1::check-details::check-run:42'
const forkRef = { host: 'gitlab.com', path: 'contributor/fork' }
const idle = { details: null, loading: false, error: null }
const pending = { details: null, loading: true, error: null }

function checkDetails(patch: Record<string, unknown> = {}) {
  return {
    name: 'verify',
    ...failed,
    detailsUrl: null,
    startedAt: null,
    completedAt: null,
    title: 'Build failed',
    summary: null,
    text: null,
    annotations: [],
    jobs: [],
    ...patch
  }
}

/** The editor slice alone, over a repo and the hosted-provider fetch the test controls. */
function createDetailsStore(state: Record<string, unknown> = {}): StoreApi<AppState> {
  // oxlint-disable-next-line typescript/no-explicit-any -- SAFETY: a partial store; tests read only the slice it builds.
  return createStore<any>()((...args: any[]) => ({
    activeWorktreeId: 'wt-1',
    repos: [{ id: 'repo-1', path: '/repo' }],
    worktreesByRepo: { 'repo-1': [{ id: 'wt-1', repoId: 'repo-1', path: '/repo' }] },
    settings: { activeRuntimeEnvironmentId: null },
    ...state,
    ...createEditorSlice(...(args as Parameters<typeof createEditorSlice>))
  })) as unknown as StoreApi<AppState>
}

const fileById = (store: StoreApi<AppState>, id: string) =>
  store.getState().openFiles.find((file) => file.id === id)
const openTab = (store: StoreApi<AppState>) => fileById(store, TAB_ID)?.checkRunDetails

function expectTab(store: StoreApi<AppState>, id: string, checkRunDetails: object): void {
  expect(store.getState().openFiles).toContainEqual(
    expect.objectContaining({ id, checkRunDetails: expect.objectContaining(checkRunDetails) })
  )
}

describe('reloading an open check-details tab', () => {
  beforeEach(() => {
    loadGitLabJobLogDetailsMock.mockReset()
  })

  it('reloads an open check-details tab from the hosted provider', async () => {
    const fetchPRCheckDetails = vi
      .fn()
      .mockResolvedValue(checkDetails({ conclusion: 'success', title: 'Build passed' }))
    const store = createDetailsStore({ fetchPRCheckDetails })
    const githubRepository = { owner: 'upstream', repo: 'project' }

    store
      .getState()
      .openCheckRunDetails('wt-1', 'repo:99', githubCheck, { ...idle, githubRepository })
    await store.getState().reloadOpenCheckRunDetailsTab(TAB_ID)

    expect(fetchPRCheckDetails).toHaveBeenCalledWith(
      '/repo',
      expect.objectContaining({ checkRunId: 42, checkName: 'verify', prRepo: githubRepository }),
      { repoId: 'repo-1' }
    )
    expectTab(store, TAB_ID, {
      loading: false,
      details: expect.objectContaining({ title: 'Build passed', conclusion: 'success' })
    })
  })

  it('stops loading when an open check-details tab loses its repository', async () => {
    const fetchPRCheckDetails = vi.fn()
    const store = createDetailsStore({ repos: [], worktreesByRepo: {}, fetchPRCheckDetails })

    store.getState().openCheckRunDetails('wt-1', 'repo:99', githubCheck, pending)
    await store.getState().reloadOpenCheckRunDetailsTab(TAB_ID)

    expect(fetchPRCheckDetails).not.toHaveBeenCalled()
    expectTab(store, TAB_ID, {
      loading: false,
      error: 'Repository details are unavailable for this check.'
    })
  })

  // Regression for #7732: refreshing a GitLab job tab through the GitHub check-runs
  // API returns null and blanks the tab the user just asked to reload.
  it('reloads an open GitLab job tab through the job trace client', async () => {
    const logTail = 'ERROR: Job failed: exit code 1'
    const job = {
      id: 42,
      name: 'test: unit',
      ...failed,
      startedAt: null,
      completedAt: null,
      logTail,
      steps: []
    }
    loadGitLabJobLogDetailsMock.mockResolvedValue(
      checkDetails({ name: 'test: unit', title: null, jobs: [job] })
    )
    const fetchPRCheckDetails = vi.fn().mockResolvedValue(null)
    const store = createDetailsStore({ fetchPRCheckDetails })
    const check = gitlabCheck(42)

    store.getState().openCheckRunDetails('wt-1', 'repo:99', check, idle)
    await store.getState().reloadOpenCheckRunDetailsTab('wt-1::check-details::gitlab-job:42')

    expect(fetchPRCheckDetails).not.toHaveBeenCalled()
    expect(loadGitLabJobLogDetailsMock).toHaveBeenCalledWith(
      expect.objectContaining({ repoPath: '/repo', repoId: 'repo-1', check })
    )
    expectTab(store, 'wt-1::check-details::gitlab-job:42', {
      loading: false,
      error: null,
      details: expect.objectContaining({ jobs: [expect.objectContaining({ logTail })] })
    })
  })

  // Regression for #7732: a fork MR's job lives in the source project, so reloading
  // without the stored project ref requests the trace from the wrong project.
  it('reloads a fork MR job tab with the stored GitLab project ref', async () => {
    loadGitLabJobLogDetailsMock.mockResolvedValue(null)
    const store = createDetailsStore({ fetchPRCheckDetails: vi.fn().mockResolvedValue(null) })
    const check = gitlabCheck(77)

    store
      .getState()
      .openCheckRunDetails('wt-1', 'repo:99', check, { ...idle, gitlabProjectRef: forkRef })
    await store.getState().reloadOpenCheckRunDetailsTab('wt-1::check-details::gitlab-job:77')

    expect(loadGitLabJobLogDetailsMock).toHaveBeenCalledWith(
      expect.objectContaining({ check, projectRef: forkRef })
    )
  })
})

describe('opening and patching a check-details tab', () => {
  const openOtherFile = (store: StoreApi<AppState>) => openRepoFile(store, 'other.ts')

  it('keeps a stored GitLab project ref when a patch omits it', () => {
    const store = createDetailsStore()
    const check = gitlabCheck(77)

    store
      .getState()
      .openCheckRunDetails('wt-1', 'repo:99', check, { ...idle, gitlabProjectRef: forkRef })
    store
      .getState()
      .patchOpenCheckRunDetails('wt-1', 'repo:99', check, { ...pending, gitlabProjectRef: null })

    expect(
      fileById(store, 'wt-1::check-details::gitlab-job:77')?.checkRunDetails?.gitlabProjectRef
    ).toEqual(forkRef)
  })

  it('patches an open check-details tab without changing the active file', () => {
    const store = createEditorTabsStore()
    store.getState().openCheckRunDetails('wt-1', 'repo:99', githubCheck, pending)
    openOtherFile(store)

    store.getState().patchOpenCheckRunDetails('wt-1', 'repo:99', githubCheck, {
      ...idle,
      details: checkDetails()
    })

    expect(store.getState().activeFileId).toBe('/repo/other.ts')
    expectTab(store, TAB_ID, {
      loading: false,
      details: expect.objectContaining({ title: 'Build failed' })
    })
  })

  it('ignores a stale check-details request after the tab context changes', () => {
    const store = createEditorTabsStore()

    store.getState().openCheckRunDetails('wt-1', 'repo:old', githubCheck, pending)
    store.getState().openCheckRunDetails('wt-1', 'repo:new', githubCheck, { ...pending })
    store.getState().patchOpenCheckRunDetails('wt-1', 'repo:old', githubCheck, {
      ...idle,
      error: 'stale request failed'
    })

    expect(openTab(store)).toEqual(expect.objectContaining({ contextKey: 'repo:new', ...pending }))
  })

  it('ignores an older check-details request in the same context', () => {
    const store = createEditorTabsStore()
    const { patchOpenCheckRunDetails, openCheckRunDetails } = store.getState()

    openCheckRunDetails('wt-1', 'repo:99', githubCheck, { requestId: 1, ...pending })
    patchOpenCheckRunDetails('wt-1', 'repo:99', githubCheck, { requestId: 2, ...pending })
    patchOpenCheckRunDetails('wt-1', 'repo:99', githubCheck, {
      requestId: 1,
      ...idle,
      error: 'stale request failed'
    })

    expect(openTab(store)).toEqual(expect.objectContaining({ requestId: 2, ...pending }))
  })

  it('does not reopen a check-details tab with an older sidebar snapshot', () => {
    const store = createEditorTabsStore()
    const openWith = (requestId: number, error: string) =>
      store
        .getState()
        .openCheckRunDetails('wt-1', 'repo:99', githubCheck, { ...idle, requestId, error })

    openWith(2, 'newer result')
    openOtherFile(store)
    openWith(1, 'stale result')

    expect(store.getState().activeFileId).toBe(TAB_ID)
    expect(openTab(store)).toEqual(expect.objectContaining({ requestId: 2, error: 'newer result' }))
  })

  it('opens check full details as a center-pane editor tab', () => {
    const store = createEditorTabsStore()

    store
      .getState()
      .openCheckRunDetails('wt-1', 'repo:99', githubCheck, { ...idle, details: checkDetails() })

    expect(store.getState().activeFileId).toBe(TAB_ID)
    expect(store.getState().openFiles).toContainEqual(
      expect.objectContaining({
        id: TAB_ID,
        mode: 'check-details',
        relativePath: 'verify',
        checkRunDetails: expect.objectContaining({
          contextKey: 'repo:99',
          check: githubCheck,
          details: expect.objectContaining({ title: 'Build failed' })
        })
      })
    )
    expect(store.getState().unifiedTabsByWorktree['wt-1']).toContainEqual(
      expect.objectContaining({ entityId: TAB_ID, contentType: 'check-details', label: 'verify' })
    )
  })
})
