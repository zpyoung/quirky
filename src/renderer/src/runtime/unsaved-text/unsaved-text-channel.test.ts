// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OpenFile } from '@/store/slices/editor'
import { getDiskBaselineSignature } from '../../../../shared/disk-baseline-signature'
import {
  UNSAVED_TEXT_CHUNK_UNITS,
  UNSAVED_TEXT_MAX_FILE_BYTES,
  type UnsavedTextEvent,
  type UnsavedTextUpdate
} from '../../../../shared/unsaved-text/unsaved-text-protocol'
import { attachEditorAutosaveController } from '@/components/editor/editor-autosave-controller'
import { requestEditorFileSave } from '@/components/editor/editor-autosave'
import {
  claimCombinedDiffView,
  clearCombinedDiffViewMemory,
  releaseCombinedDiffView,
  rememberCombinedDiffView
} from '@/components/editor/combined-diff/remember-view/combined-diff-view-cache'
import { __clearSelfWriteRegistryForTests } from '@/components/editor/editor-self-write-registry'
import {
  createEditorStore,
  createFakeEditorDisk,
  stubEditorWindowWithDisk,
  withLoadedBaselines,
  type FakeEditorDisk
} from '@/components/editor/editor-autosave-controller-test-fixture'
import { installUnsavedEditorHostReport } from '../unsaved-editor-host-report'
import { createUnsavedTextChannels } from './unsaved-text-channel'
import { LOCAL_UNSAVED_HOST } from './unsaved-editor-files'

const mocks = vi.hoisted(() => ({
  callRuntimeRpc: vi.fn(),
  subscribeRuntimeRpc: vi.fn(),
  readRuntimeFileContent: vi.fn(),
  store: { current: null as unknown }
}))

vi.mock('@/store', () => {
  type Store = { getState: () => unknown; subscribe: (listener: unknown) => () => void }
  const current = (): Store => mocks.store.current as Store
  return {
    useAppStore: {
      getState: () => current().getState(),
      subscribe: (listener: unknown) => current().subscribe(listener)
    }
  }
})
vi.mock('@/lib/connection-context', () => ({ getConnectionIdForFile: () => undefined }))
vi.mock('@/runtime/runtime-rpc-client', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  callRuntimeRpc: mocks.callRuntimeRpc
}))
vi.mock('@/runtime/runtime-rpc-subscribe', () => ({
  subscribeRuntimeRpc: mocks.subscribeRuntimeRpc
}))
vi.mock('@/runtime/runtime-file-read-client', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readRuntimeFileContent: mocks.readRuntimeFileContent
}))

const A = '/repo/a.ts'
const B = '/repo/b.ts'

type Handlers = {
  onEvent: (result: unknown) => void
  onError: (error: unknown) => void
  onClose: () => void
}
type Answer = {
  requestId: string
  texts: { path: string; entry: number; chunk: string }[]
  unavailable: string[]
  allUnavailable?: boolean
  done: boolean
}

let disk: FakeEditorDisk
let store: ReturnType<typeof createEditorStore>
let detachController: () => void
let channels: ReturnType<typeof createUnsavedTextChannels>
let subscriptions: (Handlers & { unsubscribe: ReturnType<typeof vi.fn> })[]
let answers: Answer[]
let acceptAnswers: boolean
/** The host's view of which open file is which requested path. */
let requested: Record<string, string>
/** The folders the host says overlap the workspace it asks about. */
let overlappingFolders: string[]

function tab(id: string, filePath: string): OpenFile {
  return {
    id,
    filePath,
    relativePath: filePath.slice('/repo/'.length),
    worktreeId: 'wt-1',
    language: 'typescript',
    isDirty: false,
    mode: 'edit'
  }
}

function type(id: string, text: string): void {
  store.getState().setEditorDraft(id, text)
  store.getState().markFileDirty(id, true)
}

const draft = (id: string): string | undefined => store.getState().editorDrafts[id]
const file = (id: string): OpenFile | undefined =>
  store.getState().openFiles.find((openFile) => openFile.id === id)
const send = (event: UnsavedTextEvent): void => subscriptions.at(-1)?.onEvent(event)
const settle = async (): Promise<void> => {
  await vi.advanceTimersByTimeAsync(10)
}

/** Asks the window and waits for its final answer. */
async function ask(requestId = 'r1'): Promise<void> {
  send({ type: 'requested', requestId, workspaceId: 'wt-1' })
  await vi.waitFor(() => expect(answers.some((answer) => answer.done)).toBe(true))
}

function sendUpdate(update: Partial<UnsavedTextUpdate>, text: string): void {
  send({ type: 'updateText', requestId: 'r1', index: 0, chunk: text })
  send({
    type: 'released',
    requestId: 'r1',
    updates: [
      {
        index: 0,
        path: 'a.ts',
        expectedSignature: getDiskBaselineSignature('typed a'),
        ...update
      }
    ]
  })
}

/** A combined diff of the repo, holding one section whose edit is unsaved or not. */
function combinedDiff(path: string, dirty = true, worktreeId = 'wt-1', rootPath = '/repo') {
  const lease = claimCombinedDiffView(`${worktreeId}::all-diffs`, worktreeId, undefined, {
    rootPath
  })
  rememberCombinedDiffView(lease, {
    view: {
      entrySignature: 'one',
      gitStatusSignature: '',
      sections: [
        {
          key: `unstaged:${path}`,
          path,
          status: 'modified',
          area: 'unstaged',
          originalContent: 'base',
          modifiedContent: 'typed in the diff',
          collapsed: false,
          loading: false,
          dirty,
          diffResult: null,
          largeDiffRenderLimit: null
        }
      ],
      sectionHeights: {},
      loadedIndices: [0]
    }
  })
  return lease
}

const reportedWorkspaces = (): unknown[] =>
  mocks.callRuntimeRpc.mock.calls
    .filter(([, method]) => method === 'workspaceCleanup.reportUnsavedEditors')
    .map(([, , params]) => params.worktreeIds)

/** Starts a manual save and reports whether it has reached the disk. */
function save(id = 'a'): { done: Promise<void>; written: () => boolean } {
  let written = false
  const done = requestEditorFileSave({ fileId: id }).then(() => {
    written = true
  })
  done.catch(() => {})
  return { done, written: () => written }
}

beforeEach(async () => {
  vi.useFakeTimers()
  disk = stubEditorWindowWithDisk(createFakeEditorDisk({ [A]: 'disk a', [B]: 'disk b' }))
  // happy-dom owns `window`; only the preload bridge is ours.
  const bridge = window.api
  vi.unstubAllGlobals()
  Object.assign(window, { api: bridge })
  store = createEditorStore()
  mocks.store.current = store
  store.setState({ openFiles: [tab('a', A), tab('b', B)] })
  withLoadedBaselines(store, disk)
  detachController = attachEditorAutosaveController(store)
  subscriptions = []
  answers = []
  acceptAnswers = true
  requested = { [A]: 'a.ts' }
  overlappingFolders = []
  mocks.subscribeRuntimeRpc
    .mockReset()
    .mockImplementation(
      async (_target: unknown, _method: string, _params: unknown, handlers: Handlers) => {
        const unsubscribe = vi.fn()
        subscriptions.push({ ...handlers, unsubscribe })
        return { unsubscribe }
      }
    )
  mocks.callRuntimeRpc
    .mockReset()
    .mockImplementation(
      async (
        _target: unknown,
        method: string,
        params: Answer & { paths: string[]; folders?: string[] }
      ) => {
        if (method === 'workspaceCleanup.reportUnsavedEditors') {
          return { recorded: true }
        }
        if (method === 'unsavedText.openFiles') {
          return {
            accepted: true,
            files: params.paths
              .filter((openPath) => requested[openPath])
              .map((openPath) => ({ openPath, path: requested[openPath] })),
            overlapping: params.folders?.filter((folder) => overlappingFolders.includes(folder))
          }
        }
        answers.push(params)
        return { accepted: acceptAnswers }
      }
    )
  mocks.readRuntimeFileContent
    .mockReset()
    .mockImplementation(async ({ filePath }: { filePath: string }) => ({
      content: disk.files.get(filePath) ?? '',
      isBinary: false
    }))
  channels = createUnsavedTextChannels('window-1')
  channels.ensure(LOCAL_UNSAVED_HOST)
  await settle()
})

afterEach(() => {
  channels.dispose()
  detachController()
  __clearSelfWriteRegistryForTests()
  clearCombinedDiffViewMemory()
  vi.useRealTimers()
})

describe('answering a host', () => {
  it('hands over only the requested files it holds unsaved', async () => {
    type('a', 'typed a')
    type('b', 'typed b')

    await ask()

    expect(answers.flatMap((answer) => answer.texts)).toEqual([
      { path: 'a.ts', entry: 0, chunk: 'typed a' }
    ])
    expect(answers.at(-1)).toMatchObject({ requestId: 'r1', done: true, unavailable: [] })
  })

  it('says it has nothing when no requested file is unsaved', async () => {
    type('b', 'typed b')

    await ask()

    expect(answers).toEqual([expect.objectContaining({ texts: [], unavailable: [], done: true })])
  })

  it('sends long text in pieces, and names a file over the limit instead of sending it', async () => {
    requested = { [A]: 'a.ts', [B]: 'b.ts' }
    const long = 'x'.repeat(UNSAVED_TEXT_CHUNK_UNITS * 2 + 1)
    type('a', long)
    type('b', 'y'.repeat(UNSAVED_TEXT_MAX_FILE_BYTES + 1))

    await ask()

    const sent = answers.flatMap((answer) => answer.texts)
    expect(sent.map((text) => text.chunk).join('')).toBe(long)
    expect(answers.every((answer) => answer.texts.length <= 1)).toBe(true)
    expect(answers.flatMap((answer) => answer.unavailable)).toEqual(['b.ts'])
  })
})

describe('unsaved combined diff sections', () => {
  it('names the file of one in a background tab as held but not handed over', async () => {
    releaseCombinedDiffView(combinedDiff('a.ts'))

    await ask()

    expect(answers.flatMap((answer) => answer.texts)).toEqual([])
    expect(answers.flatMap((answer) => answer.unavailable)).toEqual(['a.ts'])
  })

  it('hands over nothing for a file that a tab and a combined diff both edit', async () => {
    type('a', 'typed a')
    combinedDiff('a.ts')

    await ask()

    expect(answers.flatMap((answer) => answer.texts)).toEqual([])
    expect(answers.flatMap((answer) => answer.unavailable)).toEqual(['a.ts'])
    await save().done
  })

  it('says nothing of a section with no unsaved edit', async () => {
    combinedDiff('a.ts', false)

    await ask()

    expect(answers).toEqual([
      expect.objectContaining({ texts: [], unavailable: [], allUnavailable: false })
    ])
  })

  it('marks the whole request unavailable while another file of the workspace has a draft', async () => {
    releaseCombinedDiffView(combinedDiff('b.ts'))

    await ask()

    expect(answers.at(-1)).toMatchObject({ done: true, texts: [], allUnavailable: true })
  })

  it('counts a draft typed while it was answering', async () => {
    type('a', 'typed a')
    mocks.callRuntimeRpc.mockImplementationOnce(async () => {
      combinedDiff('b.ts')
      return { accepted: true, files: [{ openPath: A, path: 'a.ts' }] }
    })

    await ask()

    expect(answers.at(-1)).toMatchObject({ done: true, texts: [], allUnavailable: true })
    await save().done
  })

  it('is not blocked by a draft in another workspace', async () => {
    requested = { [A]: 'a.ts', [B]: 'b.ts' }
    type('a', 'typed a')
    combinedDiff('b.ts', true, 'wt-2')

    await ask()

    expect(answers.flatMap((answer) => answer.texts).map((text) => text.path)).toEqual(['a.ts'])
    expect(answers.flatMap((answer) => answer.unavailable)).toEqual(['b.ts'])
    expect(answers.at(-1)).toMatchObject({ allUnavailable: false })
  })

  it('marks the whole request unavailable for a draft in a workspace sharing the folder', async () => {
    overlappingFolders = ['/outer']
    type('a', 'typed a')
    releaseCombinedDiffView(combinedDiff('c.ts', true, 'wt-2', '/outer'))

    await ask()

    expect(answers.at(-1)).toMatchObject({ done: true, texts: [], allUnavailable: true })
    await save().done
  })

  it('asks about a folder whose draft was typed while it was asking about another', async () => {
    overlappingFolders = ['/outer']
    type('a', 'typed a')
    combinedDiff('c.ts', true, 'wt-2', '/unrelated')
    const answerHost = mocks.callRuntimeRpc.getMockImplementation()!
    mocks.callRuntimeRpc.mockImplementation(async (target, method, params) => {
      if (params.folders?.includes('/unrelated')) {
        combinedDiff('c.ts', true, 'wt-3', '/outer')
      }
      return answerHost(target, method, params)
    })

    await ask()

    expect(answers.at(-1)).toMatchObject({ done: true, texts: [], allUnavailable: true })
  })

  it('counts the workspace as holding unsaved files for as long as the draft lasts', async () => {
    channels.dispose()
    subscriptions.length = 0
    const stop = installUnsavedEditorHostReport()
    await settle()

    const lease = combinedDiff('a.ts')
    await settle()
    expect(reportedWorkspaces().at(-1)).toEqual(['wt-1'])
    expect(subscriptions).toHaveLength(1)

    // A revalidation drops the cached view, but the mounted sections still hold the edit.
    rememberCombinedDiffView(lease, { view: undefined })
    await settle()
    expect(reportedWorkspaces().at(-1)).toEqual(['wt-1'])

    combinedDiff('a.ts', false)
    await settle()
    expect(reportedWorkspaces().at(-1)).toEqual([])
    stop()
  })
})

describe('holding saves', () => {
  it('holds a manual save of a file it handed over until the host lets go', async () => {
    type('a', 'typed a')
    await ask()

    const manual = save()
    await settle()
    expect(manual.written()).toBe(false)
    send({ type: 'released', requestId: 'r1', updates: [] })
    await manual.done

    expect(disk.files.get(A)).toBe('typed a')
  })

  it('leaves other files free to save', async () => {
    type('a', 'typed a')
    type('b', 'typed b')
    await ask()

    await save('b').done

    expect(disk.files.get(B)).toBe('typed b')
  })

  it('holds autosave, then saves once released', async () => {
    store.setState({
      settings: { ...store.getState().settings!, editorAutoSave: true, editorAutoSaveDelayMs: 250 }
    })
    type('a', 'typed a')
    await ask()

    await vi.advanceTimersByTimeAsync(5_000)
    expect(disk.files.get(A)).toBe('disk a')
    send({ type: 'released', requestId: 'r1', updates: [] })
    await vi.advanceTimersByTimeAsync(1_000)

    expect(disk.files.get(A)).toBe('typed a')
  })

  it('lets a save through after ten seconds without a release', async () => {
    type('a', 'typed a')
    await ask()
    const manual = save()

    await vi.advanceTimersByTimeAsync(9_000)
    expect(manual.written()).toBe(false)
    await vi.advanceTimersByTimeAsync(1_000)
    await manual.done

    expect(disk.files.get(A)).toBe('typed a')
  })

  it.each([
    ['closes', (handlers: Handlers) => handlers.onClose()],
    ['fails', (handlers: Handlers) => handlers.onError({ code: 'connection_lost' })],
    ['ends', (handlers: Handlers) => handlers.onEvent({ type: 'end' })]
  ])('lets go when the connection %s, and listens again', async (_how, drop) => {
    type('a', 'typed a')
    type('b', 'typed b')
    await ask()
    const manual = save()

    drop(subscriptions[0])
    await manual.done
    await vi.advanceTimersByTimeAsync(10_000)

    expect(disk.files.get(A)).toBe('typed a')
    expect(subscriptions).toHaveLength(2)
  })

  it('holds nothing when the host no longer takes its answer', async () => {
    type('a', 'typed a')
    acceptAnswers = false
    await ask()

    await save().done

    expect(disk.files.get(A)).toBe('typed a')
  })

  it('holds nothing for a request the host gave up on before it was answered', async () => {
    type('a', 'typed a')

    send({ type: 'requested', requestId: 'r1', workspaceId: 'wt-1' })
    send({ type: 'released', requestId: 'r1', updates: [] })
    await settle()
    await save().done

    expect(answers).toEqual([])
    expect(disk.files.get(A)).toBe('typed a')
  })

  it('does not ask an older host again', async () => {
    subscriptions[0].onError({ code: 'method_not_found' })

    await vi.advanceTimersByTimeAsync(60_000)
    channels.ensure(LOCAL_UNSAVED_HOST)
    await settle()

    expect(subscriptions).toHaveLength(1)
  })
})

describe('applying an update', () => {
  it('replaces the buffer, keeps it unsaved, and saves over the file the host wrote', async () => {
    type('a', 'typed a')
    await ask()
    disk.files.set(A, 'reverted a')
    store.getState().setExternalMutation('a', 'changed')

    sendUpdate(
      {
        diskBefore: getDiskBaselineSignature('disk a'),
        diskAfter: getDiskBaselineSignature('reverted a')
      },
      'typed, reverted a'
    )
    await settle()

    expect(draft('a')).toBe('typed, reverted a')
    expect(file('a')).toMatchObject({ isDirty: true, externalMutation: undefined })
    expect(disk.files.get(A)).toBe('reverted a')
    await save().done
    expect(disk.files.get(A)).toBe('typed, reverted a')
  })

  it('does nothing when the buffer changed since the answer', async () => {
    type('a', 'typed a')
    await ask()
    type('a', 'typed a, and more')
    disk.files.set(A, 'reverted a')

    sendUpdate(
      {
        diskBefore: getDiskBaselineSignature('disk a'),
        diskAfter: getDiskBaselineSignature('reverted a')
      },
      'typed, reverted a'
    )
    await settle()

    expect(draft('a')).toBe('typed a, and more')
    await expect(save().done).rejects.toThrow('changed on disk')
    expect(disk.files.get(A)).toBe('reverted a')
  })

  it('leaves the conflict for the user when the file changed again after the host wrote it', async () => {
    type('a', 'typed a')
    await ask()
    disk.files.set(A, 'someone else')

    sendUpdate(
      {
        diskBefore: getDiskBaselineSignature('disk a'),
        diskAfter: getDiskBaselineSignature('reverted a')
      },
      'typed, reverted a'
    )
    await settle()

    await expect(save().done).rejects.toThrow('changed on disk')
    expect(disk.files.get(A)).toBe('someone else')
  })
})

describe('the unsaved-files report', () => {
  it('listens under the reporting window’s id once the window holds unsaved files', async () => {
    channels.dispose()
    subscriptions.length = 0
    const stop = installUnsavedEditorHostReport()
    await settle()
    expect(subscriptions).toHaveLength(0)

    type('a', 'typed a')
    await settle()

    const report = mocks.callRuntimeRpc.mock.calls.findLast(
      ([, method, params]) =>
        method === 'workspaceCleanup.reportUnsavedEditors' && params.worktreeIds.length > 0
    )
    expect(mocks.subscribeRuntimeRpc).toHaveBeenLastCalledWith(
      { kind: 'local' },
      'unsavedText.subscribe',
      { reporterId: report?.[2].reporterId },
      expect.anything()
    )
    stop()
    expect(subscriptions[0].unsubscribe).toHaveBeenCalled()
  })
})
