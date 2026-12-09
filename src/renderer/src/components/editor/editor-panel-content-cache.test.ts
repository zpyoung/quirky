// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { getRuntimeGitDiff } from '@/runtime/runtime-git-diff-client'
import { makeOpenFile } from '@/store/slices/store-session-test-harness'
import { seedCachedDiffContents, syncEditorPanelContentCache } from './editor-panel-content-cache'
import type { DiffContent } from './editor-panel-content-types'
import { useEditorPanelDiffContentLoader } from './useEditorPanelDiffContentLoader'

vi.mock('@/runtime/runtime-git-diff-client', () => ({
  getRuntimeGitBranchDiff: vi.fn(),
  getRuntimeGitCommitDiff: vi.fn(),
  getRuntimeGitDiff: vi.fn()
}))
vi.mock('@/lib/file-owner-runtime-target', () => ({
  requireRuntimeTargetForFileOwner: () => ({ kind: 'local' })
}))

it('drops the cached diff when its reload fails, so a remount does not replay the error', async () => {
  const file = makeOpenFile({
    id: 'diff-tab',
    worktreeId: 'wt-1',
    filePath: '/repo/src/a.ts',
    relativePath: 'src/a.ts',
    mode: 'diff',
    diffSource: 'unstaged'
  })
  let contents: Record<string, DiffContent> = {}
  const { result } = renderHook(() =>
    useEditorPanelDiffContentLoader({
      diffReadGenerationCounterRef: { current: 0 },
      diffReadGenerationRef: { current: {} },
      outstandingDiffReadsRef: { current: {} },
      setDiffContents: (update) => {
        contents = typeof update === 'function' ? update(contents) : update
      }
    })
  )

  vi.mocked(getRuntimeGitDiff).mockResolvedValueOnce({
    kind: 'text',
    originalContent: 'before',
    modifiedContent: 'after',
    originalIsBinary: false,
    modifiedIsBinary: false
  })
  await result.current(file, { force: true })
  syncEditorPanelContentCache({}, contents, [file])
  expect(seedCachedDiffContents([file])[file.id]?.modifiedContent).toBe('after')

  vi.mocked(getRuntimeGitDiff).mockRejectedValueOnce(new Error('connection lost'))
  await result.current(file, { force: true })
  syncEditorPanelContentCache({}, contents, [file])
  expect(seedCachedDiffContents([file])).toEqual({})
})
