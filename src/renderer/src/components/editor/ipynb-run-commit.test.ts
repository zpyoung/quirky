import { expect, it, vi } from 'vitest'
import type { StoreApi } from 'zustand'
import type { AppState } from '@/store'
import { needsSavePromptOnClose } from '@/store/slices/editor/buffers/editor-buffer-close-rule'
import type { KernelFrameEvent } from '../../../../shared/notebook-kernel-types'
import { QUIRKY_EDITOR_SAVE_AND_CLOSE_EVENT } from './editor-autosave'
import { attachEditorAutosaveController } from './editor-autosave-controller'
import { createEditorStore } from './editor-autosave-controller-test-fixture'
import { stubGuardedDisk } from './editor-save-guarded-disk-fixture'
import { parseIpynb } from './ipynb-parse'

const storeRef = vi.hoisted((): { current: StoreApi<AppState> | null } => ({ current: null }))

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }))
vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => storeRef.current?.getState(),
    subscribe: (listener: (state: AppState, previous: AppState) => void) =>
      storeRef.current?.subscribe(listener)
  }
}))

const NOTEBOOK = '/repo/nb.ipynb'
const store = createEditorStore()
storeRef.current = store

const disk = stubGuardedDisk({
  [NOTEBOOK]: JSON.stringify({
    nbformat: 4,
    nbformat_minor: 5,
    metadata: { language_info: { name: 'python' } },
    cells: ['a', 'b'].map((id) => ({
      id,
      cell_type: 'code',
      metadata: {},
      execution_count: null,
      outputs: [],
      source: [`run_${id}()`]
    }))
  })
})
let emitFrame: (event: KernelFrameEvent) => void = () => {}
Object.assign(window.api.fs, {
  readFile: async ({ filePath }: { filePath: string }) => ({
    content: disk.files.get(filePath),
    isBinary: false
  })
})
Object.assign(window.api, {
  notebook: {
    listPythonEnvironments: async () => ({
      workspace: [{ path: '/repo/.venv/bin/python', name: '.venv' }],
      path: []
    }),
    startKernel: async () => ({ status: 'ready' }),
    execute: vi.fn(),
    shutdownKernel: vi.fn(),
    onKernelFrame: (listener: (event: KernelFrameEvent) => void) => {
      emitFrame = listener
      return () => {}
    }
  }
})

// The session subscribes to the store and kernel frames above when it loads.
const { runCells, trustNotebook } = await import('./ipynb-kernel-session')

function finishCell(text: string, executionCount: number): void {
  emitFrame({
    filePath: NOTEBOOK,
    frame: { type: 'stream', content: { name: 'stdout', text } }
  })
  emitFrame({
    filePath: NOTEBOOK,
    frame: { type: 'done', status: 'ok', execution_count: executionCount }
  })
}

it('asks to save cells that finished with no viewer, and saving on close writes their outputs', async () => {
  store.getState().openFile({
    filePath: NOTEBOOK,
    relativePath: 'nb.ipynb',
    worktreeId: 'wt-1',
    language: 'json',
    mode: 'edit'
  })
  const fileId = store.getState().openFiles[0].id
  const detach = attachEditorAutosaveController(store)
  try {
    trustNotebook(NOTEBOOK)
    await runCells(
      NOTEBOOK,
      [
        { key: 'a', code: 'run_a()' },
        { key: 'b', code: 'run_b()' }
      ],
      '/repo'
    )
    expect(needsSavePromptOnClose(store.getState(), fileId)).toBe(false)

    finishCell('first\n', 1)
    await vi.waitFor(() => expect(needsSavePromptOnClose(store.getState(), fileId)).toBe(true))
    finishCell('second\n', 2)

    window.dispatchEvent(
      new CustomEvent(QUIRKY_EDITOR_SAVE_AND_CLOSE_EVENT, { detail: { fileId } })
    )
    await vi.waitFor(() => expect(store.getState().openFiles).toEqual([]))
    expect(parseIpynb(disk.files.get(NOTEBOOK) ?? '').cells).toMatchObject([
      { executionCount: 1, outputs: [{ kind: 'stream', text: 'first\n' }] },
      { executionCount: 2, outputs: [{ kind: 'stream', text: 'second\n' }] }
    ])
  } finally {
    detach()
  }
})
