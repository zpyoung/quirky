// @vitest-environment happy-dom

import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readyBehavior } from '@/components/behavior-review/behavior-review.test-fixture'
import type * as LocalCapabilities from '@/runtime/local-runtime-capabilities'
import type * as RuntimeRpc from '@/runtime/runtime-rpc-client'
import { useAppStore } from '@/store'
import type { OpenFile } from '@/store/slices/editor'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/constants'
import type {
  GitBranchChangeEntry,
  GitBranchCompareSummary
} from '../../../../../../shared/git-diff-compare-types'
import { useCombinedDiffEntrySet } from '../resolve-changes/use-combined-diff-entry-set'
import { useCombinedDiffBehavior } from './use-combined-diff-behavior'

const asked = vi.hoisted((): Record<string, unknown>[] => [])
vi.mock('@/runtime/local-runtime-capabilities', async (importOriginal) => {
  const { REVIEW_BEHAVIOR_RUNTIME_CAPABILITY } =
    await import('../../../../../../shared/source-control-runtime-capabilities')
  const capabilities = [REVIEW_BEHAVIOR_RUNTIME_CAPABILITY]
  return {
    ...(await importOriginal<typeof LocalCapabilities>()),
    ensureLocalRuntimeCapabilities: async () => capabilities,
    readLocalRuntimeCapabilitiesOrUnknown: () => capabilities
  }
})
vi.mock('@/runtime/runtime-rpc-client', async (importOriginal) => ({
  ...(await importOriginal<typeof RuntimeRpc>()),
  callRuntimeRpc: async (
    _target: unknown,
    _method: string,
    params: { comparison: { mode: string; head: string } }
  ) => {
    asked.push(params)
    const { mode, head } = params.comparison
    if (mode === 'unpinned') {
      const behavior = { state: 'unavailable', reason: 'not-pinned' }
      return { version: 1, pinned: null, moved: false, behavior }
    }
    const version = { commit: head, tree: head }
    return {
      version: 1,
      pinned: {
        provider: 'git',
        repoId: null,
        workspaceId: 'wt',
        mode,
        base: version,
        head: version
      },
      moved: false,
      behavior: readyBehavior()
    }
  }
}))

const BASE = 'a'.repeat(40)
const HEAD = 'b'.repeat(40)
const entry: GitBranchChangeEntry = {
  path: 'src/retry.ts',
  oldPath: 'src/old.ts',
  status: 'renamed'
}
const compare = {
  baseRef: 'origin/main',
  baseOid: BASE,
  compareRef: 'feature',
  headOid: HEAD,
  mergeBase: BASE,
  compareVersion: 'one'
}
const file: OpenFile = {
  id: 'combined',
  filePath: '/repo',
  relativePath: '',
  worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
  language: 'plaintext',
  isDirty: false,
  mode: 'diff'
}
const live: GitBranchCompareSummary = { ...compare, changedFiles: 1, status: 'ready' }
const sectionsRef = { current: [] }
const openBranchAllDiffs = vi.fn()
const initialAppState = useAppStore.getState()

beforeEach(() => {
  asked.length = 0
  openBranchAllDiffs.mockClear()
  useAppStore.setState({ openBranchAllDiffs })
})
afterEach(() => {
  cleanup()
  useAppStore.setState(initialAppState, true)
})

function follow(over: Partial<OpenFile>, onNavigate = vi.fn()) {
  const shown = { ...file, ...over }
  const none: never[] = []
  return renderHook(
    ({ summary }: { summary: GitBranchCompareSummary }) => {
      const entrySet = useCombinedDiffEntrySet({
        file: shown,
        gitStatusEntries: none,
        liveBranchEntries: none,
        sectionsRef
      })
      return useCombinedDiffBehavior({ branchSummary: summary, entrySet, file: shown, onNavigate })
    },
    { initialProps: { summary: live } }
  )
}

it('pins the commits of a branch or a commit, and has the host explain uncommitted files', async () => {
  const branch = follow({
    diffSource: 'combined-branch',
    branchCompare: compare,
    branchEntriesSnapshot: [entry]
  })
  await waitFor(() => expect(branch.result.current.behavior).not.toBeNull())
  expect(asked).toEqual([
    {
      member: { workspaceId: FLOATING_TERMINAL_WORKTREE_ID },
      provider: 'git',
      comparison: { mode: 'merge-base', base: BASE, head: HEAD },
      refs: { base: 'origin/main', head: 'feature' },
      start: false,
      retry: false
    }
  ])
  cleanup()

  const commit = follow({
    diffSource: 'combined-commit',
    commitCompare: {
      commitOid: HEAD,
      parentOid: null,
      compareRef: 'bbbbbbb',
      baseRef: 'empty tree',
      compareVersion: 'two'
    }
  })
  await waitFor(() => expect(commit.result.current.behavior).not.toBeNull())
  expect(asked[1]).toMatchObject({ comparison: { mode: 'direct', base: null, head: HEAD } })
  expect(asked[1]).not.toHaveProperty('refs')
  cleanup()

  const uncommitted = follow({ diffSource: 'combined-uncommitted' })
  await waitFor(() => expect(uncommitted.result.current.behavior).not.toBeNull())
  expect(asked[2]).toMatchObject({ comparison: { mode: 'unpinned' } })
  expect(uncommitted.result.current.behavior?.state).toMatchObject({ reason: 'not-pinned' })
})

it('takes a cited line to the committed section of its file', async () => {
  const onNavigate = vi.fn()
  const { result } = follow(
    {
      diffSource: 'combined-all',
      branchCompare: { ...compare, compareRef: 'opened' },
      branchEntriesSnapshot: [entry],
      uncommittedEntriesSnapshot: [{ path: 'src/retry.ts', status: 'modified', area: 'unstaged' }]
    },
    onNavigate
  )
  await waitFor(() => expect(result.current.behavior).not.toBeNull())
  act(() => result.current.behavior?.setOpen(true))
  const passages = { path: 'src/retry.ts', passages: [], onMissing: vi.fn() }

  act(() => result.current.column.onShowInDiff(passages))

  expect(onNavigate).toHaveBeenCalledExactlyOnceWith(entry)
  expect(result.current.cited).toMatchObject({
    sectionKey: 'combined-branch:src/retry.ts',
    passages
  })
  expect(result.current.column.notes).toEqual(['Uncommitted changes aren’t included.'])
})

it('asks again when the branch moves, and offers the versions it has now', async () => {
  const { result, rerender } = follow({
    diffSource: 'combined-branch',
    branchCompare: compare,
    branchEntriesSnapshot: [entry]
  })
  await waitFor(() => expect(asked).toHaveLength(1))
  expect(result.current.column.onOpenLatest).toBeUndefined()
  const pushed = { ...live, headOid: 'c'.repeat(40) }

  rerender({ summary: pushed })

  await waitFor(() => expect(asked).toHaveLength(2))
  expect(asked[1]).toEqual(asked[0])
  result.current.column.onOpenLatest?.()
  expect(openBranchAllDiffs).toHaveBeenCalledExactlyOnceWith(
    FLOATING_TERMINAL_WORKTREE_ID,
    '/repo',
    pushed,
    undefined
  )
})
