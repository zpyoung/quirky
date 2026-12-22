import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as EditorAutosaveModule from '@/components/editor/editor-autosave'
import type * as CrossPlatformPathModule from '../../../shared/cross-platform-path'
import type { FsChangedPayload } from '../../../shared/filesystem-entry-types'

const pathOperationCounts = vi.hoisted(() => ({ normalizations: 0 }))

vi.mock('@/store', () => ({ useAppStore: { getState: vi.fn() } }))
vi.mock('@/components/editor/editor-autosave', async (importOriginal) => {
  const actual = await importOriginal<typeof EditorAutosaveModule>()
  return { ...actual, notifyEditorExternalFileChange: vi.fn() }
})
vi.mock('../../../shared/cross-platform-path', async (importOriginal) => {
  const actual = await importOriginal<typeof CrossPlatformPathModule>()
  return {
    ...actual,
    normalizeRuntimePathForComparison: (value: string) => {
      pathOperationCounts.normalizations++
      return actual.normalizeRuntimePathForComparison(value)
    }
  }
})

import { useAppStore } from '@/store'
import {
  getOpenFilesForExternalFileChange,
  notifyEditorExternalFileChange
} from '@/components/editor/editor-autosave'
import { buildEditorExternalWatchEventHandler as createExternalWatchEventHandler } from './editor-external-watch-event-reconciliation'

const EVENT_COUNT = 5_000
const OPEN_FILE_COUNT = 100
const payloadWorktreePath = '/workspace/repo'

describe('external watcher path matching complexity', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    vi.clearAllMocks()
    pathOperationCounts.normalizations = 0
    vi.stubGlobal('window', { dispatchEvent: vi.fn() })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('bounds a maximum-sized batch by events plus open files', () => {
    const openFiles = Array.from({ length: OPEN_FILE_COUNT }, (_, index) => ({
      id: `/workspace/repo/file-${index}.ts`,
      filePath: `/workspace/repo/file-${index}.ts`,
      relativePath: `file-${index}.ts`,
      worktreeId: 'wt-1',
      mode: 'edit' as const,
      isDirty: false
    }))
    const initialOpenFiles = [
      ...openFiles,
      {
        id: 'combined-diff',
        filePath: payloadWorktreePath,
        relativePath: '',
        worktreeId: 'wt-1',
        mode: 'diff' as const,
        diffSource: 'combined-uncommitted' as const,
        isDirty: false
      }
    ]
    vi.mocked(useAppStore.getState).mockReturnValue({
      openFiles: initialOpenFiles,
      setExternalMutation: vi.fn()
    } as never)
    const payload: FsChangedPayload = {
      worktreePath: payloadWorktreePath,
      events: Array.from({ length: EVENT_COUNT }, (_, index) => ({
        kind: 'update' as const,
        absolutePath: `/workspace/repo/file-${index}.ts`
      }))
    }
    const { handleFsChanged, dispose } = createExternalWatchEventHandler(() => ({
      worktreeId: 'wt-1',
      worktreePath: payload.worktreePath,
      connectionId: undefined,
      runtimeEnvironmentId: null
    }))

    const startedAt = process.hrtime.bigint()
    handleFsChanged(payload)
    const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000
    vi.advanceTimersByTime(100)
    expect(notifyEditorExternalFileChange).toHaveBeenCalledTimes(EVENT_COUNT)
    // Why: a tab/store update during debounce must rebuild the index once, not rescan per event.
    const currentOpenFiles = initialOpenFiles.map((file) => ({ ...file }))
    for (const [notification] of vi.mocked(notifyEditorExternalFileChange).mock.calls) {
      getOpenFilesForExternalFileChange(currentOpenFiles as never, notification)
    }
    const pathOperations = pathOperationCounts.normalizations

    console.info('STA-3942 watcher oracle', { pathOperations, elapsedMs })
    expect(pathOperations).toBeLessThanOrEqual(3 * (EVENT_COUNT + initialOpenFiles.length))
    dispose()
  })
})
