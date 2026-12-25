// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import type React from 'react'
import { toast } from 'sonner'
import { afterEach, expect, it, vi } from 'vitest'
import {
  ConfirmationDialogContext,
  type ConfirmationDialogContextValue
} from '@/components/confirmation-dialog-context'
import {
  compareDiskWritePrecondition,
  type FileWriteDiskPrecondition,
  type FileWriteResult
} from '../../../../../../shared/file-write-disk-precondition'
import { getDiskBaselineSignature } from '../../../../../../shared/disk-baseline-signature'
import type { DiffSection } from '../../diff-section-types'
import type { OpenFile } from '@/store/slices/editor'
import type * as EditorFileOperationOwner from '@/lib/editor-file-operation-owner'
import { useCombinedDiffSectionActions } from './use-combined-diff-section-actions'
import { getStoredTextDiffResult } from '../../large-diff-section-content'

const mocks = vi.hoisted(() => ({ writeRuntimeFile: vi.fn() }))

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))
vi.mock('@/runtime/runtime-file-mutation-client', () => ({
  writeRuntimeFile: mocks.writeRuntimeFile
}))
vi.mock('@/lib/editor-file-operation-owner', async (importOriginal) => ({
  ...(await importOriginal<typeof EditorFileOperationOwner>()),
  getEditorFileOperationContext: () => ({ target: { kind: 'local' } })
}))
vi.mock('@/store', () => {
  const state = { worktreesByRepo: {}, openFile: vi.fn(), openBranchDiff: vi.fn() }
  const useAppStore = Object.assign((select: (s: typeof state) => unknown) => select(state), {
    getState: () => state
  })
  return { useAppStore }
})

afterEach(() => {
  cleanup()
  mocks.writeRuntimeFile.mockReset()
  vi.mocked(toast.error).mockClear()
})

const file: OpenFile = {
  id: 'combined',
  filePath: '/repo',
  relativePath: '',
  worktreeId: 'wt-1',
  language: 'plaintext',
  isDirty: false,
  mode: 'diff'
}

function section(): DiffSection {
  return {
    key: 'a.ts',
    path: 'a.ts',
    status: 'modified',
    originalContent: 'old',
    modifiedContent: 'section edit',
    collapsed: false,
    loading: false,
    dirty: true,
    diffResult: {
      kind: 'text',
      originalContent: 'old',
      modifiedContent: 'loaded',
      originalIsBinary: false,
      modifiedIsBinary: false
    },
    largeDiffRenderLimit: null
  }
}

it('guards section saves, marks a refusal as a section conflict, and overwrites only on request', async () => {
  const sections = [section()]
  const setSections = vi.fn()
  const { result } = renderHook(() =>
    useCombinedDiffSectionActions({
      activeGroupId: undefined,
      branchCompare: null,
      canOpenWorkspaceFileBrowserForPath: () => false,
      commitCompare: null,
      file,
      isAllMode: false,
      isBranchMode: false,
      isCommitMode: false,
      sections,
      sectionsRef: { current: sections },
      setSectionHeights: vi.fn(),
      setSections
    })
  )

  mocks.writeRuntimeFile.mockResolvedValueOnce({ ok: false, diskConflict: 'changed' })
  await act(() => result.current.handleSectionSaveRef.current(0))
  const guarded = {
    expectedSignature: getDiskBaselineSignature('loaded'),
    allowMissing: false,
    requireLosslessUtf8: true
  }
  expect(mocks.writeRuntimeFile.mock.calls[0]?.[4]).toEqual(guarded)
  const [[markConflict]] = setSections.mock.calls
  expect(markConflict(sections)).toEqual([{ ...sections[0], saveConflict: true }])

  // Saving again stays guarded; only the conflict bar's Overwrite writes plain.
  mocks.writeRuntimeFile.mockResolvedValueOnce({ ok: false, diskConflict: 'changed' })
  await act(() => result.current.handleSectionSaveRef.current(0))
  expect(mocks.writeRuntimeFile.mock.calls[1]?.[4]).toEqual(guarded)

  mocks.writeRuntimeFile.mockResolvedValueOnce({ ok: true })
  await act(() => result.current.handleSectionSaveRef.current(0, 'overwrite'))
  expect(mocks.writeRuntimeFile.mock.calls[2]?.[4]).toBeUndefined()
})

const LIMITED: DiffSection['largeDiffRenderLimit'] = {
  limited: true,
  reason: 'character-count',
  lineCounts: null,
  characterCount: 7_000_000,
  limits: { maxLinesPerSide: 120_000, maxCombinedCharacters: 6_000_000 }
}

function renderSave(sections: DiffSection[], setSections = vi.fn()) {
  return renderHook(() =>
    useCombinedDiffSectionActions({
      activeGroupId: undefined,
      branchCompare: null,
      canOpenWorkspaceFileBrowserForPath: () => false,
      commitCompare: null,
      file,
      isAllMode: false,
      isBranchMode: false,
      isCommitMode: false,
      sections,
      sectionsRef: { current: sections },
      setSectionHeights: vi.fn(),
      setSections
    })
  ).result
}

// Why limited: a huge paste into an empty file trips the live render limit without pruning the load.
it('treats an empty loaded file as a known version, even after a huge paste', async () => {
  const empty: DiffSection = {
    ...section(),
    diffResult: {
      kind: 'text',
      originalContent: 'old',
      modifiedContent: '',
      originalIsBinary: false,
      modifiedIsBinary: false
    },
    largeDiffRenderLimit: LIMITED
  }
  const result = renderSave([empty])
  mocks.writeRuntimeFile.mockResolvedValueOnce({ ok: true })
  await act(() => result.current.handleSectionSaveRef.current(0))
  expect(mocks.writeRuntimeFile.mock.calls[0]?.[4]).toEqual({
    expectedSignature: getDiskBaselineSignature(''),
    allowMissing: false,
    requireLosslessUtf8: true
  })
})

it('refuses to guess a version for a load whose bodies were pruned', async () => {
  const loaded = section().diffResult
  const pruned: DiffSection = {
    ...section(),
    diffResult: loaded && getStoredTextDiffResult(loaded, LIMITED),
    largeDiffRenderLimit: LIMITED
  }
  const setSections = vi.fn()
  const result = renderSave([pruned], setSections)
  await act(() => result.current.handleSectionSaveRef.current(0))
  expect(mocks.writeRuntimeFile).not.toHaveBeenCalled()
  expect(setSections.mock.calls[0]?.[0]([pruned])).toEqual([{ ...pruned, saveConflict: true }])
})

it('serializes overlapping saves of one section and never clobbers newer edits', async () => {
  let resolveFirst: (value: { ok: true }) => void = () => undefined
  let resolveSecond: (value: { ok: true }) => void = () => undefined
  mocks.writeRuntimeFile
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve
        })
    )
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSecond = resolve
        })
    )
  const sectionsRef: { current: DiffSection[] } = {
    current: [{ ...section(), modifiedContent: 'first' }]
  }
  const setSections = vi.fn((update: React.SetStateAction<DiffSection[]>) => {
    sectionsRef.current = typeof update === 'function' ? update(sectionsRef.current) : update
  })
  const { result } = renderHook(() =>
    useCombinedDiffSectionActions({
      activeGroupId: undefined,
      branchCompare: null,
      canOpenWorkspaceFileBrowserForPath: () => false,
      commitCompare: null,
      file,
      isAllMode: false,
      isBranchMode: false,
      isCommitMode: false,
      sections: sectionsRef.current,
      sectionsRef,
      setSectionHeights: vi.fn(),
      setSections
    })
  )

  const first = result.current.handleSectionSaveRef.current(0)
  await act(async () => undefined)
  // The user keeps typing while the first write is in flight, then saves again.
  sectionsRef.current = [{ ...sectionsRef.current[0], modifiedContent: 'second' }]
  const second = result.current.handleSectionSaveRef.current(0)
  await act(async () => undefined)
  expect(mocks.writeRuntimeFile).toHaveBeenCalledTimes(1)

  resolveFirst({ ok: true })
  await act(() => first)
  // The older write moved only the baseline; the newer text stays unsaved.
  expect(sectionsRef.current[0]).toMatchObject({ modifiedContent: 'second', dirty: true })
  expect(mocks.writeRuntimeFile).toHaveBeenCalledTimes(2)

  resolveSecond({ ok: true })
  await act(() => second)
  expect(mocks.writeRuntimeFile.mock.calls[1]?.[2]).toBe('second')
  expect(mocks.writeRuntimeFile.mock.calls[1]?.[4]).toEqual({
    expectedSignature: getDiskBaselineSignature('first'),
    allowMissing: false,
    requireLosslessUtf8: true
  })
  expect(sectionsRef.current[0]).toMatchObject({ modifiedContent: 'second', dirty: false })
})

it('applies a queued save to the section clicked even after rows are rebuilt', async () => {
  let resolveFirst: (value: { ok: true }) => void = () => undefined
  mocks.writeRuntimeFile
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve
        })
    )
    .mockResolvedValue({ ok: true })
  const clicked: DiffSection = {
    ...section(),
    key: 'b.ts',
    path: 'b.ts',
    modifiedContent: 'b edit'
  }
  const sectionsRef: { current: DiffSection[] } = {
    current: [{ ...section(), modifiedContent: 'a edit' }, clicked]
  }
  const { result } = renderHook(() =>
    useCombinedDiffSectionActions({
      activeGroupId: undefined,
      branchCompare: null,
      canOpenWorkspaceFileBrowserForPath: () => false,
      commitCompare: null,
      file,
      isAllMode: false,
      isBranchMode: false,
      isCommitMode: false,
      sections: sectionsRef.current,
      sectionsRef,
      setSectionHeights: vi.fn(),
      setSections: vi.fn()
    })
  )

  const first = result.current.handleSectionSaveRef.current(1)
  await act(async () => undefined)
  const overwrite = result.current.handleSectionSaveRef.current(1, 'overwrite')
  // The list is rebuilt while both wait: the clicked section moves to index 0.
  sectionsRef.current = [clicked, { ...section(), modifiedContent: 'a edit' }]
  resolveFirst({ ok: true })
  await act(() => Promise.all([first, overwrite]))

  const paths = mocks.writeRuntimeFile.mock.calls.map(([, path]) => path)
  expect(paths).toEqual(['/repo/b.ts', '/repo/b.ts'])
  expect(mocks.writeRuntimeFile.mock.calls[1]?.[4]).toBeUndefined()
})

// "café" saved as Latin-1, decoded as UTF-8.
const LATIN1 = 'caf\uFFFD'

function openLatin1Section(confirm: ConfirmationDialogContextValue | null) {
  const disk = { text: LATIN1 }
  mocks.writeRuntimeFile.mockImplementation(
    async (
      _context: unknown,
      _path: string,
      content: string,
      _access: unknown,
      precondition?: FileWriteDiskPrecondition
    ): Promise<FileWriteResult> => {
      const conflict = precondition
        ? compareDiskWritePrecondition(precondition, disk.text, content)
        : null
      if (conflict && conflict !== 'identical') {
        return { ok: false, diskConflict: conflict }
      }
      disk.text = content
      return { ok: true }
    }
  )
  const sectionsRef: { current: DiffSection[] } = {
    current: [
      {
        ...section(),
        modifiedContent: `${LATIN1}!`,
        diffResult: {
          kind: 'text',
          originalContent: 'old',
          modifiedContent: LATIN1,
          originalIsBinary: false,
          modifiedIsBinary: false
        }
      }
    ]
  }
  const { result } = renderHook(
    () =>
      useCombinedDiffSectionActions({
        activeGroupId: undefined,
        branchCompare: null,
        canOpenWorkspaceFileBrowserForPath: () => false,
        commitCompare: null,
        file,
        isAllMode: false,
        isBranchMode: false,
        isCommitMode: false,
        sections: sectionsRef.current,
        sectionsRef,
        setSectionHeights: vi.fn(),
        setSections: (update) => {
          sectionsRef.current = typeof update === 'function' ? update(sectionsRef.current) : update
        }
      }),
    {
      wrapper: ({ children }: { children: React.ReactNode }) => (
        <ConfirmationDialogContext.Provider value={confirm}>
          {children}
        </ConfirmationDialogContext.Provider>
      )
    }
  )
  return {
    disk,
    sectionsRef,
    save: () => act(() => result.current.handleSectionSaveRef.current(0))
  }
}

it('leaves a non-UTF-8 file and the unsaved edit alone when the conversion is declined', async () => {
  const confirm = vi.fn(async () => false)
  const { disk, sectionsRef, save } = openLatin1Section(confirm)
  const unsaved = sectionsRef.current
  await save()
  expect(confirm).toHaveBeenCalledTimes(1)
  expect(disk.text).toBe(LATIN1)
  // Unchanged, so still dirty and without the conflict bar, whose Reload would drop the edit.
  expect(sectionsRef.current).toBe(unsaved)
  expect(toast.error).not.toHaveBeenCalled()
})

it('rewrites a non-UTF-8 file as UTF-8 once the conversion is confirmed', async () => {
  const { disk, sectionsRef, save } = openLatin1Section(vi.fn(async () => true))
  await save()
  expect(disk.text).toBe(`${LATIN1}!`)
  expect(sectionsRef.current[0]).toMatchObject({ modifiedContent: `${LATIN1}!`, dirty: false })
})

it('still refuses a confirmed conversion when the file changed behind the dialog', async () => {
  const opened = openLatin1Section(async () => {
    opened.disk.text = 'external edit'
    return true
  })
  await opened.save()
  expect(opened.disk.text).toBe('external edit')
  expect(opened.sectionsRef.current[0]).toMatchObject({ dirty: true, saveConflict: true })
})

it('refuses to save a non-UTF-8 file when no one can be asked', async () => {
  const { disk, sectionsRef, save } = openLatin1Section(null)
  const unsaved = sectionsRef.current
  await save()
  expect(disk.text).toBe(LATIN1)
  expect(sectionsRef.current).toBe(unsaved)
  expect(toast.error).toHaveBeenCalledWith("This file isn't UTF-8 text, so it wasn't saved.")
})
