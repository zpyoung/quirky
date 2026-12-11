import { describe, expect, it } from 'vitest'
import type { OpenFile } from '@/store/slices/editor'
import { createEditorStore } from './editor-autosave-controller-test-fixture'
import { editorFileHoldKey, pathMutationHoldKeys } from './editor-autosave-holds'

function tab(id: string, filePath: string, patch: Partial<OpenFile> = {}): OpenFile {
  return {
    id,
    filePath,
    relativePath: filePath.split('/').pop() ?? filePath,
    worktreeId: 'wt-other',
    language: 'typescript',
    isDirty: true,
    mode: 'edit',
    ...patch
  }
}

describe('discard hold keys', () => {
  const state = createEditorStore().getState()
  const remote = { runtimeEnvironmentId: 'env-1' }

  it('keeps a POSIX backslash file apart from the slash path', () => {
    const backslash = tab('a', '/repo/a\\b.ts', remote)
    const slash = tab('b', '/repo/a/b.ts', remote)
    // Both resolve to the remote host (not a per-tab fallback), yet stay distinct.
    expect([editorFileHoldKey(state, backslash), editorFileHoldKey(state, slash)]).not.toContain(
      'a'
    )
    expect(editorFileHoldKey(state, backslash)).not.toBe(editorFileHoldKey(state, slash))
    const discarded = pathMutationHoldKeys(state, {
      worktreeId: 'wt-1',
      worktreePath: '/repo',
      relativePath: 'a/b.ts',
      ...remote
    })
    expect(discarded.has(editorFileHoldKey(state, slash))).toBe(true)
    expect(discarded.has(editorFileHoldKey(state, backslash))).toBe(false)
  })

  it('still matches one file across an edit tab and an unstaged diff tab', () => {
    const editTab = tab('a', '/repo/a/b.ts', remote)
    const diffTab = tab('b', '/repo/a/b.ts', { ...remote, mode: 'diff', diffSource: 'unstaged' })
    expect(editorFileHoldKey(state, editTab)).toBe(editorFileHoldKey(state, diffTab))
  })
})
