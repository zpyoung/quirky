import { useAppStore } from '@/store'
import type { OpenFile } from '@/store/slices/editor'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { editorFileHoldKey } from '@/components/editor/editor-autosave-holds'
import { flushPendingEditorBuffer } from '@/components/editor/editor-pending-flush'
import { editorModelDraftHolder } from '@/components/editor/editor-save-disk-precondition'
import {
  UNSAVED_TEXT_MAX_FILE_BYTES,
  UNSAVED_TEXT_WAIT_MS,
  batchUnsavedTextItems,
  chunkUnsavedText,
  type UnsavedTextAnswerResult,
  type UnsavedTextEvent,
  type UnsavedTextOpenFilesResult
} from '../../../../shared/unsaved-text/unsaved-text-protocol'
import {
  holdsUnsavedText,
  unsavedCombinedDiffFilesByHost,
  unsavedFilesByHost,
  unsavedHostTarget
} from './unsaved-editor-files'
import { findBlockingCombinedDiffs } from './unsaved-combined-diff-block'
import { drainEditorWrites, holdEditorSaves } from './unsaved-text-save-hold'
import { applyUnsavedTextUpdate } from './unsaved-text-update'

type Request = {
  requestId: string
  workspaceId: string
  /** True once the host let go or the connection dropped: nothing more may be held or sent. */
  closed: boolean
  /** Requested path → the tabs handed over and held for it. */
  held: Map<string, { fileIds: string[]; release: () => void }>
  chunks: Map<number, string[]>
}

export type UnsavedTextResponder = {
  handle: (event: UnsavedTextEvent) => void
  /** The connection is gone, and every hold with it. */
  dispose: () => void
}

function releaseHolds(request: Request): void {
  for (const { release } of request.held.values()) {
    release()
  }
  request.held.clear()
}

/** False when the tab's pending input can't be committed, so its buffer isn't its whole text. */
function flushTab(fileId: string): boolean {
  try {
    flushPendingEditorBuffer(useAppStore.getState(), fileId)
    return true
  } catch {
    return false
  }
}

/** Every tab of each asked file, including views that hold no edits of their own. */
function tabsByRequestedPath(
  candidates: readonly OpenFile[],
  requestedAs: ReadonlyMap<string, string>
): Map<string, OpenFile[]> {
  const state = useAppStore.getState()
  const pathOfKey = new Map<string, string>()
  for (const file of candidates) {
    const path = requestedAs.get(file.filePath)
    if (path !== undefined) {
      pathOfKey.set(editorFileHoldKey(state, file), path)
    }
  }
  const tabs = new Map<string, OpenFile[]>()
  for (const file of state.openFiles) {
    const path = pathOfKey.get(editorFileHoldKey(state, file))
    if (path !== undefined) {
      tabs.set(path, [...(tabs.get(path) ?? []), file])
    }
  }
  return tabs
}

/** `keptBack` names paths whose edits can't be handed over wherever else they are open. */
function readUnsavedTexts(
  tabs: ReadonlyMap<string, readonly OpenFile[]>,
  keptBack: Iterable<string>
): {
  texts: { path: string; text: string }[]
  unavailable: string[]
} {
  const texts: { path: string; text: string }[] = []
  const unavailable = new Set<string>(keptBack)
  for (const [path, views] of tabs) {
    const distinct = new Set<string>()
    for (const { id } of views) {
      const flushed = flushTab(id)
      const state = useAppStore.getState()
      const file = state.openFiles.find((tab) => tab.id === id)
      if (!file || (flushed && !holdsUnsavedText(state, file))) {
        continue
      }
      const holder = editorModelDraftHolder(state, file)
      const text = state.editorDrafts[id] ?? (holder && state.editorDrafts[holder.id])
      if (
        !flushed ||
        text === undefined ||
        new TextEncoder().encode(text).byteLength > UNSAVED_TEXT_MAX_FILE_BYTES
      ) {
        unavailable.add(path)
      } else {
        distinct.add(text)
      }
    }
    for (const text of distinct) {
      texts.push({ path, text })
    }
  }
  return {
    texts: texts.filter(({ path }) => !unavailable.has(path)),
    unavailable: [...unavailable]
  }
}

export function createUnsavedTextResponder(host: string, reporterId: string): UnsavedTextResponder {
  const requests = new Map<string, Request>()

  const drop = (request: Request): void => {
    request.closed = true
    requests.delete(request.requestId)
    releaseHolds(request)
  }

  const answer = async (request: Request): Promise<void> => {
    const call = <T>(method: string, params: Record<string, unknown>): Promise<T> =>
      callRuntimeRpc<T>(
        unsavedHostTarget(host),
        method,
        { requestId: request.requestId, reporterId, ...params },
        { timeoutMs: UNSAVED_TEXT_WAIT_MS }
      )

    for (const { id } of useAppStore.getState().openFiles) {
      flushTab(id)
    }
    const candidates = unsavedFilesByHost(useAppStore.getState()).get(host) ?? []
    const inCombinedDiffs = unsavedCombinedDiffFilesByHost(useAppStore.getState()).get(host) ?? []
    const requestedAs = new Map<string, string>()
    const openPaths = [...new Set([...candidates, ...inCombinedDiffs].map((file) => file.filePath))]
    for (const paths of batchUnsavedTextItems(openPaths, (path) => path.length)) {
      const result = await call<UnsavedTextOpenFilesResult>('unsavedText.openFiles', { paths })
      if (!result.accepted || request.closed) {
        return
      }
      for (const { openPath, path } of result.files) {
        requestedAs.set(openPath, path)
      }
    }
    if (request.closed) {
      return
    }

    const tabs = tabsByRequestedPath(candidates, requestedAs)
    for (const [path, views] of tabs) {
      const fileIds = views.map((file) => file.id)
      request.held.set(path, { fileIds, release: holdEditorSaves(fileIds) })
    }
    await drainEditorWrites(useAppStore.getState(), [...tabs.values()].flat())
    if (request.closed) {
      return
    }
    const blockedByCombinedDiff = await findBlockingCombinedDiffs(
      host,
      request.workspaceId,
      (folders) => call('unsavedText.openFiles', { paths: [], folders })
    )
    if (!blockedByCombinedDiff || request.closed) {
      return
    }

    // Why: a combined diff can't take a merged text back, so its file has to be left alone.
    const read = readUnsavedTexts(
      tabs,
      inCombinedDiffs.flatMap((file) => requestedAs.get(file.filePath) ?? [])
    )
    // Why the whole workspace: changing any of its files can rebuild a combined diff, dropping drafts.
    const allUnavailable = blockedByCombinedDiff()
    const texts = allUnavailable ? [] : read.texts
    for (const [path, hold] of request.held) {
      if (!texts.some((entry) => entry.path === path)) {
        hold.release()
        request.held.delete(path)
      }
    }
    const pieces = texts.flatMap(({ path, text }, entry) =>
      chunkUnsavedText(text).map((chunk) => ({ path, entry, chunk }))
    )
    const batches = batchUnsavedTextItems(pieces, (piece) => piece.chunk.length)
    const last = batches.pop() ?? []
    for (const [index, batch] of [...batches, last].entries()) {
      const done = index === batches.length
      const { accepted } = await call<UnsavedTextAnswerResult>('unsavedText.answer', {
        texts: batch,
        unavailable: done ? read.unavailable : [],
        allUnavailable,
        done
      })
      if (!accepted) {
        drop(request)
        return
      }
    }
  }

  return {
    handle: (event) => {
      if (event.type === 'requested') {
        const request: Request = {
          requestId: event.requestId,
          workspaceId: event.workspaceId,
          closed: false,
          held: new Map(),
          chunks: new Map()
        }
        requests.set(request.requestId, request)
        answer(request).catch((error: unknown) => {
          // Unanswered, the host leaves every file it asked about alone.
          console.warn('[unsaved-text] could not answer a host:', error)
          drop(request)
        })
      } else if (event.type === 'updateText') {
        const chunks = requests.get(event.requestId)?.chunks
        chunks?.set(event.index, [...(chunks.get(event.index) ?? []), event.chunk])
      } else if (event.type === 'released') {
        const request = requests.get(event.requestId)
        if (!request) {
          return
        }
        request.closed = true
        const applied = event.updates.map(async (update) => {
          const fileIds = request.held.get(update.path)?.fileIds
          const text = request.chunks.get(update.index)?.join('')
          if (fileIds && text !== undefined) {
            await applyUnsavedTextUpdate(fileIds, update, text)
          }
        })
        Promise.all(applied)
          .catch((error: unknown) => {
            console.warn('[unsaved-text] could not apply a host’s text:', error)
          })
          .finally(() => drop(request))
      }
    },
    dispose: () => {
      for (const request of requests.values()) {
        drop(request)
      }
    }
  }
}
