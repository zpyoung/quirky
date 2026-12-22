import { describe, expect, it, vi } from 'vitest'
import type { FsChangeEvent } from '../../../../shared/filesystem-entry-types'
import type { DirCache } from './file-explorer-types'
import { processFileExplorerFsPayload } from './file-explorer-watch-reconcile'

const root = '/'
const child = (name: string): string => `/${name}`

function processRootEvent(event: FsChangeEvent): ReturnType<typeof vi.fn> {
  const refreshDir = vi.fn()
  const rootCache: DirCache = {
    children: [],
    operationOwner: { kind: 'local' }
  }

  processFileExplorerFsPayload({
    payload: { worktreePath: root, events: [event] },
    currentWorktreePath: root,
    worktreeId: 'folder::filesystem-root',
    cache: { [root]: rootCache },
    expanded: new Set(),
    setDirCache: vi.fn(),
    setSelectedPath: vi.fn(),
    refreshDir,
    refreshTree: vi.fn()
  })

  return refreshDir
}

describe('filesystem-root watcher reconciliation', () => {
  it('refreshes the root for an update-only create', () => {
    const refreshDir = processRootEvent({
      kind: 'update',
      absolutePath: child('new-file.txt'),
      isDirectory: false
    })

    expect(refreshDir).toHaveBeenCalledOnce()
    expect(refreshDir).toHaveBeenCalledWith(root)
  })

  it('refreshes the root after a delete', () => {
    const refreshDir = processRootEvent({
      kind: 'delete',
      absolutePath: child('removed-file.txt')
    })

    expect(refreshDir).toHaveBeenCalledOnce()
    expect(refreshDir).toHaveBeenCalledWith(root)
  })

  it('refreshes the root once after a rename', () => {
    const refreshDir = processRootEvent({
      kind: 'rename',
      oldAbsolutePath: child('old-file.txt'),
      absolutePath: child('new-file.txt'),
      isDirectory: false
    })

    expect(refreshDir).toHaveBeenCalledOnce()
    expect(refreshDir).toHaveBeenCalledWith(root)
  })
})
