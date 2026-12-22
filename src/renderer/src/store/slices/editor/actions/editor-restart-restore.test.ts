// @vitest-environment happy-dom

import { describe, expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import type { OpenFile } from '../types/open-file'
import type { WorkspaceSessionState } from '../../../../../../shared/workspace-session-state-types'
import { parseWorkspaceSessionSalvaging } from '../../../../../../shared/workspace-session-salvage'
import { buildWorkspaceSessionPayload } from '../../../../lib/workspace-session'
import { shouldDeleteUntouchedUntitledFile } from '../tabs/untitled-file-cleanup'

const WORKTREE_ID = 'repo::/repo'

function resetCatalog(openFiles: OpenFile[] = []): void {
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a partial catalog with only the fields hydration validity reads.
    {
      repos: [{ id: 'repo', path: '/repo', kind: 'git', executionHostId: 'local' }],
      worktreesByRepo: {
        repo: [{ id: WORKTREE_ID, repoId: 'repo', path: '/repo', hostId: 'local', branch: '' }]
      },
      detectedWorktreesByRepo: {},
      folderWorkspaces: [],
      openFiles
    } as unknown as Partial<AppState>
  )
}

function restart(file: OpenFile): OpenFile | undefined {
  resetCatalog([file])
  const saved = buildWorkspaceSessionPayload(useAppStore.getState())
  const parsed = parseWorkspaceSessionSalvaging(JSON.parse(JSON.stringify(saved)))
  if (!parsed.ok) {
    throw new Error(parsed.error)
  }
  useAppStore.setState({ openFiles: [] })
  useAppStore.getState().hydrateEditorSession(parsed.value)
  return useAppStore.getState().openFiles.find((f) => f.filePath === file.filePath)
}

const untitled: OpenFile = {
  id: '/repo/untitled.md',
  filePath: '/repo/untitled.md',
  relativePath: 'untitled.md',
  worktreeId: WORKTREE_ID,
  language: 'markdown',
  mode: 'edit',
  isDirty: false,
  isUntitled: true
}

describe('an untitled note across a restart', () => {
  it('stays untitled, so close still deletes the empty placeholder and save asks for a name', () => {
    const restored = restart(untitled)

    expect(restored?.isUntitled).toBe(true)
    expect(shouldDeleteUntouchedUntitledFile(restored, false)).toBe(true)
  })

  it('keeps a note created with content from being deleted on close', () => {
    const restored = restart({ ...untitled, deleteUntouchedOnClose: false })

    expect(restored?.isUntitled).toBe(true)
    expect(restored?.deleteUntouchedOnClose).toBe(false)
    expect(shouldDeleteUntouchedUntitledFile(restored, false)).toBe(false)
  })

  it('stays named after Keep name clears the flag', () => {
    useAppStore.setState({ openFiles: [{ ...untitled, deleteUntouchedOnClose: false }] })
    useAppStore.getState().clearUntitled(untitled.id)
    const restored = restart(useAppStore.getState().openFiles[0]!)

    expect(restored?.isUntitled).toBeUndefined()
    expect(restored?.deleteUntouchedOnClose).toBeUndefined()
  })

  it('leaves an ordinary file ordinary, as a session saved before the flags existed loads', () => {
    const restored = restart({ ...untitled, isUntitled: undefined })

    expect(restored).toBeDefined()
    expect(restored?.isUntitled).toBeUndefined()
    expect(shouldDeleteUntouchedUntitledFile(restored, false)).toBe(false)
  })
})

describe('an unsaved draft whose workspace folder disappeared while Quirky was closed', () => {
  it('is still in the session the window saves after restoring', () => {
    resetCatalog()
    const session: WorkspaceSessionState = {
      activeRepoId: null,
      activeWorktreeId: null,
      activeTabId: null,
      tabsByWorktree: {},
      terminalLayoutsByTabId: {},
      openFilesByWorktree: {
        'repo::/gone': [
          {
            filePath: '/gone/a.md',
            relativePath: 'a.md',
            worktreeId: 'repo::/gone',
            language: 'markdown',
            dirtyDraftContent: 'unsaved'
          }
        ]
      }
    }

    useAppStore.getState().hydrateEditorSession(session)
    const saved = buildWorkspaceSessionPayload(useAppStore.getState())

    expect(saved.openFilesByWorktree?.['repo::/gone']).toEqual([
      expect.objectContaining({ filePath: '/gone/a.md', dirtyDraftContent: 'unsaved' })
    ])
  })
})
