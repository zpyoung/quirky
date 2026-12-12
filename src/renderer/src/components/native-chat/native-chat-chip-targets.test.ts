import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = {
  repos: [{ id: 'repo-1', path: '/repo', kind: 'git' }],
  getKnownWorktreeById: (id: string) => (id === 'wt-1' ? { id, repoId: 'repo-1' } : undefined),
  retainIssuesTarget: vi.fn(() => ({ key: 'issues-key', release: vi.fn() })),
  selectIssue: vi.fn(),
  openIssuesPage: vi.fn(),
  openTaskPage: vi.fn(),
  openCommitAllDiffs: vi.fn()
}
let owner: { kind: 'local' } | { kind: 'environment'; environmentId: string } | null = {
  kind: 'local'
}

vi.mock('@/store', () => ({ useAppStore: { getState: () => state } }))
vi.mock('@/lib/resolve-owner', () => ({ runtimeTargetForWorkspaceOwner: () => owner }))
vi.mock('@/lib/connection-context', () => ({ getConnectionId: () => null }))
const issuesGet = vi.fn()
const issuesSummary = vi.fn()
vi.mock('@/runtime/runtime-issues-client', () => ({
  issuesGet: (...args: unknown[]) => issuesGet(...args),
  issuesSummary: (...args: unknown[]) => issuesSummary(...args),
  IssuesRpcError: class IssuesRpcError extends Error {
    constructor(
      readonly code: string,
      message: string
    ) {
      super(message)
    }
  }
}))
const lookupWorkItem = vi.fn()
vi.mock('@/lib/github-work-item-source-lookup', () => ({
  lookupGitHubWorkItemForSource: (...args: unknown[]) => lookupWorkItem(...args)
}))
const commitCompare = vi.fn()
vi.mock('@/runtime/runtime-git-diff-client', () => ({
  getRuntimeGitCommitCompare: (...args: unknown[]) => commitCompare(...args)
}))
const listRuntimeFiles = vi.fn()
const searchRuntimeFilePaths = vi.fn()
vi.mock('@/runtime/runtime-file-search-client', () => ({
  listRuntimeFiles: (...args: unknown[]) => listRuntimeFiles(...args),
  searchRuntimeFilePaths: (...args: unknown[]) => searchRuntimeFilePaths(...args)
}))

import { IssuesRpcError } from '@/runtime/runtime-issues-client'
import {
  createNativeChatChipAssets,
  resolveUniqueBareWorkspaceFiles
} from './native-chat-chip-targets'

const repoScope = { worktreeId: 'wt-1', worktreePath: '/repo', runtimeEnvironmentId: null }
const folderScope = {
  worktreeId: 'folder:notes',
  worktreePath: '/notes',
  runtimeEnvironmentId: null
}
const ready = {
  summary: {
    commitOid: '411a6511d1aa',
    parentOid: null,
    compareRef: '411a651',
    baseRef: 'empty tree',
    changedFiles: 1,
    status: 'ready'
  },
  entries: [{ path: 'a.ts', status: 'modified' }]
}

const qrkProject = { projectKey: 'quirky', prefix: 'QRK', triageCount: 0, openCount: 1 }

beforeEach(() => {
  owner = { kind: 'local' }
  vi.clearAllMocks()
  issuesSummary.mockResolvedValue({ revision: 1, perProject: [qrkProject], lastConversion: null })
  listRuntimeFiles.mockResolvedValue([])
  searchRuntimeFilePaths.mockResolvedValue({ files: [], truncated: false })
})

describe('createNativeChatChipAssets', () => {
  it('resolves an issue in a folder workspace but never its pull request or commit mentions', async () => {
    issuesGet.mockResolvedValue({ issue: { id: 'QRK-38' }, activity: [] })
    const assets = createNativeChatChipAssets(folderScope)
    const found = await assets.resolveChips([
      { kind: 'issue', key: 'QRK-38' },
      { kind: 'pr', number: 770 },
      { kind: 'commit', rev: '411a6511d1' }
    ])
    expect(found).toEqual({ 'issue:QRK-38': true, 'pr:770': false, 'commit:411a6511d1': false })
    expect(issuesGet).toHaveBeenCalledWith(
      { kind: 'local' },
      { id: 'QRK-38', target: { workspace: 'folder:notes' } }
    )
    expect(lookupWorkItem).not.toHaveBeenCalled()
    expect(commitCompare).not.toHaveBeenCalled()
  })

  it('keeps unknown, ambiguous and failed lookups as text', async () => {
    issuesGet.mockRejectedValue(new IssuesRpcError('not_found', 'No issue UTF-8'))
    lookupWorkItem.mockResolvedValue(null)
    commitCompare.mockResolvedValue({
      summary: { ...ready.summary, status: 'invalid-commit' },
      entries: []
    })
    const found = await createNativeChatChipAssets(repoScope).resolveChips([
      { kind: 'issue', key: 'UTF-8' },
      { kind: 'pr', number: 9 },
      { kind: 'commit', rev: 'abc1234' }
    ])
    expect(found).toEqual({ 'issue:UTF-8': false, 'pr:9': false, 'commit:abc1234': false })
  })

  it("looks up only keys carrying the workspace's issue prefix", async () => {
    issuesGet.mockResolvedValue({ issue: { id: 'QRK-38' }, activity: [] })
    const assets = createNativeChatChipAssets(repoScope)
    const found = await assets.resolveChips([
      { kind: 'issue', key: 'UTF-8' },
      { kind: 'issue', key: 'SHA-256' },
      { kind: 'issue', key: 'ISO-8601' },
      { kind: 'issue', key: 'QRK-38' }
    ])
    expect(found).toEqual({
      'issue:UTF-8': false,
      'issue:SHA-256': false,
      'issue:ISO-8601': false,
      'issue:QRK-38': true
    })
    expect(issuesGet).toHaveBeenCalledExactlyOnceWith(
      { kind: 'local' },
      { id: 'QRK-38', target: { workspace: 'wt-1' } }
    )
    await assets.resolveChips([{ kind: 'issue', key: 'QRK-39' }])
    expect(issuesSummary).toHaveBeenCalledOnce()
  })

  it('looks every issue key up when the host cannot name its prefixes', async () => {
    issuesSummary.mockRejectedValue(new Error('socket closed'))
    issuesGet.mockRejectedValue(new IssuesRpcError('not_found', 'No issue UTF-8'))
    const found = await createNativeChatChipAssets(repoScope).resolveChips([
      { kind: 'issue', key: 'UTF-8' }
    ])
    expect(found).toEqual({ 'issue:UTF-8': false })
    expect(issuesGet).toHaveBeenCalledOnce()
  })

  it('leaves out a lookup that never reached the host, so the chat asks again', async () => {
    issuesGet.mockRejectedValue(new Error('socket closed'))
    commitCompare.mockRejectedValue(new Error('timed out'))
    const found = await createNativeChatChipAssets(repoScope).resolveChips([
      { kind: 'issue', key: 'QRK-38' },
      { kind: 'commit', rev: 'abc1234' }
    ])
    expect(found).toEqual({})
  })

  it('resolves nothing when the workspace owner cannot be named', async () => {
    owner = null
    const found = await createNativeChatChipAssets(repoScope).resolveChips([
      { kind: 'issue', key: 'QRK-38' }
    ])
    expect(found).toEqual({ 'issue:QRK-38': false })
    expect(issuesGet).not.toHaveBeenCalled()
  })

  it('opens a resolved commit and pull request with what the lookup returned', async () => {
    const item = { id: 'u', type: 'pr', number: 770, title: 't', repoId: 'repo-1' }
    lookupWorkItem.mockResolvedValue(item)
    commitCompare.mockResolvedValue(ready)
    const assets = createNativeChatChipAssets(repoScope)
    await assets.resolveChips([
      { kind: 'pr', number: 770 },
      { kind: 'commit', rev: '411a6511d1' }
    ])
    assets.openChip({ kind: 'commit', rev: '411a6511d1' })
    expect(state.openCommitAllDiffs).toHaveBeenCalledWith(
      'wt-1',
      '/repo',
      ready.summary,
      ready.entries,
      '411a651'
    )
    assets.openChip({ kind: 'pr', number: 770 })
    expect(state.openTaskPage).toHaveBeenCalledWith({
      taskSource: 'github',
      preselectedRepoId: 'repo-1',
      openGitHubWorkItem: item
    })
  })

  it('selects the issue on the Issues page for the chat workspace', () => {
    createNativeChatChipAssets(repoScope).openChip({ kind: 'issue', key: 'QRK-38' })
    expect(state.retainIssuesTarget).toHaveBeenCalledWith({ workspace: 'wt-1' }, undefined, 'full')
    expect(state.selectIssue).toHaveBeenCalledWith('issues-key', 'QRK-38')
    expect(state.openIssuesPage).toHaveBeenCalledWith({ target: { workspace: 'wt-1' } })
  })
})

describe('resolveUniqueBareWorkspaceFiles', () => {
  it('resolves a bare filename to its sole exact-basename file in a local workspace', async () => {
    listRuntimeFiles.mockResolvedValue([
      'docs/quirk/specs/x/logic.md',
      'src/logic.md.bak',
      'docs/logic.mdx'
    ])
    const found = await resolveUniqueBareWorkspaceFiles(repoScope, ['logic.md', 'logic.md'])
    expect(found.get('logic.md')).toBe('docs/quirk/specs/x/logic.md')
    expect(listRuntimeFiles).toHaveBeenCalledOnce()
    expect(listRuntimeFiles).toHaveBeenCalledWith(
      expect.objectContaining({
        target: { kind: 'local' },
        worktreeId: 'wt-1',
        worktreePath: '/repo'
      }),
      expect.objectContaining({ rootPath: '/repo', nameFilter: 'logic.md', maxResults: 32 })
    )
    expect(searchRuntimeFilePaths).not.toHaveBeenCalled()
  })

  it('settles ambiguous and missing bare filenames as null', async () => {
    listRuntimeFiles.mockImplementation((_context: unknown, args: { nameFilter: string }) =>
      args.nameFilter === 'logic.md'
        ? ['a/logic.md', 'b/logic.md']
        : ['src/other.md', 'logic.md.bak']
    )
    const found = await resolveUniqueBareWorkspaceFiles(repoScope, ['logic.md', 'missing.md'])
    expect(found.get('logic.md')).toBeNull()
    expect(found.get('missing.md')).toBeNull()
  })

  it('never resolves from an incomplete listing or an unsafe returned path', async () => {
    listRuntimeFiles.mockResolvedValue(
      Array.from({ length: 32 }, (_unused, index) => `docs/${index}/logic.md`)
    )
    expect(
      (await resolveUniqueBareWorkspaceFiles(repoScope, ['logic.md'])).get('logic.md')
    ).toBeNull()
    listRuntimeFiles.mockResolvedValue(['../logic.md', '/logic.md', 'a//logic.md'])
    expect(
      (await resolveUniqueBareWorkspaceFiles(repoScope, ['logic.md'])).get('logic.md')
    ).toBeNull()
  })

  it('resolves through the owning environment host and refuses its truncated results', async () => {
    owner = { kind: 'environment', environmentId: 'env-1' }
    searchRuntimeFilePaths.mockResolvedValue({
      files: ['docs/logic.md', 'logic.md.bak'],
      truncated: false
    })
    const found = await resolveUniqueBareWorkspaceFiles(repoScope, ['logic.md'])
    expect(found.get('logic.md')).toBe('docs/logic.md')
    expect(searchRuntimeFilePaths).toHaveBeenCalledWith(
      expect.objectContaining({ target: { kind: 'environment', environmentId: 'env-1' } }),
      expect.objectContaining({ query: 'logic.md', limit: 32 })
    )
    expect(listRuntimeFiles).not.toHaveBeenCalled()
    searchRuntimeFilePaths.mockResolvedValue({ files: ['docs/logic.md'], truncated: true })
    expect(
      (await resolveUniqueBareWorkspaceFiles(repoScope, ['logic.md'])).get('logic.md')
    ).toBeNull()
  })

  it('leaves an unanswered lookup out and searches at most one batch of names', async () => {
    listRuntimeFiles.mockRejectedValue(new Error('socket closed'))
    const unanswered = await resolveUniqueBareWorkspaceFiles(repoScope, ['logic.md'])
    expect(unanswered.has('logic.md')).toBe(false)
    listRuntimeFiles.mockReset().mockResolvedValue([])
    const names = Array.from({ length: 25 }, (_unused, index) => `file${index}.ts`)
    const found = await resolveUniqueBareWorkspaceFiles(repoScope, names)
    expect(listRuntimeFiles).toHaveBeenCalledTimes(24)
    expect(found.has('file23.ts')).toBe(true)
    expect(found.has('file24.ts')).toBe(false)
  })

  it('settles bare filenames as null when the workspace owner cannot be named', async () => {
    owner = null
    const found = await resolveUniqueBareWorkspaceFiles(repoScope, ['logic.md'])
    expect(found.get('logic.md')).toBeNull()
    expect(listRuntimeFiles).not.toHaveBeenCalled()
    expect(searchRuntimeFilePaths).not.toHaveBeenCalled()
  })
})
