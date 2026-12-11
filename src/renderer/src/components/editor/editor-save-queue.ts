import type { StoreApi } from 'zustand'
import type { AppState } from '@/store'
import type { OpenFile } from '@/store/slices/editor'
import { findWorktreeById } from '@/store/slices/worktree-helpers'
import { getEditorFileOperationContext } from '@/lib/editor-file-operation-owner'
import {
  isAutosaveSuspendedForFile,
  normalizeAutoSaveDelayMs,
  QUIRKY_EDITOR_FILE_SAVED_EVENT,
  type EditorFileSavedDetail
} from './editor-autosave'
import { flushPendingEditorBuffer, hasPendingEditorBufferChange } from './editor-pending-flush'
import { createAutoSaveHolds, editorPathHoldKey } from './editor-autosave-holds'
import {
  editorBufferIdOfView,
  editorBufferSiblingViewIds,
  editorBufferViewIds
} from '@/store/slices/editor/buffers/editor-buffer-views'
import { editorAutoSaveDueRecords } from './editor-autosave-due-records'
import {
  clearSelfWrite,
  recordSelfWrite,
  SELF_WRITE_REMOTE_TTL_MS
} from './editor-self-write-registry'
import { getDiskBaselineSignature } from '../../../../shared/disk-baseline-signature'
import { editorTabFileAccess } from '@/lib/local-file-access'
import { isEditorLargePasteInFlight } from './editor-large-paste-in-flight'
import {
  markEditorSaveRefusal,
  settleEditorRecordAfterWrite,
  settleEditorWriteWithoutViews,
  setModelExternalMutation,
  waitForModelBaselineRestamps
} from './editor-save-rebaseline'
import type { FileWriteResult } from '../../../../shared/file-write-disk-precondition'
import {
  EDITOR_GRANT_OWNER_CHANGED_MESSAGE,
  editorSavePrecondition,
  editorTabModelUri,
  editorSaveGrant,
  isCodeViewTab,
  writeEditorSave,
  type EditorSaveResult,
  type EditorSaveTrigger
} from './editor-save-disk-precondition'
import { editorFormatOnSave } from './editor-format-on-save'
import { insertFinalNewlineBeforeSave } from './editor-final-newline'
import { withEditorFileWriteLock } from './editor-file-write-lock'
import {
  editorSaveWriterView,
  liveEditorRecordView,
  liveEditorSaveWriter
} from './editor-save-writer-view'
import { editorBufferIdForFile } from '@/store/slices/editor/buffers/editor-buffer-identity-cache'
import { createEditorSaveSlots, type EditorSaveRequest } from './editor-save-slots'
import {
  discardedEditorRecordIds,
  EditorSaveDiscardedError,
  editorDiscardEpoch,
  forgetEditorDiscardEpoch
} from './editor-discard-epoch'
import { releaseNonUtf8PausesWithoutDirtyTab } from './editor-non-utf8-autosave-pause'
import { editorBufferOf } from '@/store/slices/editor/buffers/editor-buffer-record'

export type AppStoreApi = Pick<StoreApi<AppState>, 'getState' | 'subscribe'>

export type EditorSaveQueue = {
  queueSave: (
    file: OpenFile,
    fallbackContent: string,
    trigger?: EditorSaveTrigger
  ) => Promise<EditorSaveResult>
  /** Flushes pending text, drops the autosave timer, then waits for the running and queued saves. */
  settleFileSaves: (fileId: string, flush?: boolean) => Promise<void>
  /** Pauses autosave of these files (hold keys), in every workspace, until the release runs. */
  holdAutoSave: (keys: ReadonlySet<string>) => () => void
  syncAutoSave: () => void
  dispose: () => void
}

class EditorSaveMovedError extends Error {}

function normalizedOwner(file: OpenFile): string | null {
  return file.runtimeEnvironmentId?.trim() || null
}

/** A file renamed or re-owned mid-save keeps its edits dirty; autosave retries at the new location. */
function refuseMovedSave(trigger: EditorSaveTrigger): EditorSaveResult {
  if (trigger === 'autosave') {
    return 'failed'
  }
  throw new Error(
    'This file moved while it was saving. Save again to write it at its new location.'
  )
}

// Why: keeping the save queue, settle coordination, and the debounce timers that feed it together avoids split-brain saves.
export function createEditorSaveQueue(store: AppStoreApi): EditorSaveQueue {
  // Keyed by record.
  const autoSaveTimers = new Map<string, number>()
  const autoSaveScheduledContent = new Map<string, string>()

  const recordKeyOf = (fileId: string): string => editorBufferIdOfView(store.getState(), fileId)

  const clearScheduledAutoSave = (key: string): void => {
    const timerId = autoSaveTimers.get(key)
    if (timerId !== undefined) {
      window.clearTimeout(timerId)
      autoSaveTimers.delete(key)
    }
    autoSaveScheduledContent.delete(key)
  }

  const holds = createAutoSaveHolds(store.getState, () => syncAutoSave())

  const writeSave = async (
    writerId: string,
    writerViewIds: readonly string[],
    request: EditorSaveRequest,
    lockedPath: string
  ): Promise<EditorSaveResult> => {
    const { trigger, requestedFromCodeView } = request
    const state = store.getState()
    // Why: the write-lock wait may have closed the writer; another view of its record holds the text.
    const liveFile = liveEditorSaveWriter(state, writerId, writerViewIds, trigger)
    if (!liveFile) {
      return 'failed'
    }
    // A move during the lock wait leaves this save holding the old path's lock.
    if (liveFile.filePath !== lockedPath) {
      return refuseMovedSave(trigger)
    }
    const fileId = liveFile.id
    // Why views, not the record id: `fileId` may close mid-write, and a re-key keeps views, not ids.
    const recordViewIds = [fileId, ...editorBufferSiblingViewIds(state, fileId)]
    const identityKey = editorBufferIdForFile(liveFile, state)
    if (liveFile.csvPreviewOnly === true) {
      throw new Error('Large CSV previews are read-only.')
    }

    // Why: read-only tabs (AI Vault View Log) must never write the agent-owned artifact through editor paths.
    if (liveFile.readOnly === true) {
      return 'failed'
    }

    if (liveFile.pendingOwnerMigration === true) {
      if (trigger === 'autosave') {
        return 'failed'
      }
      throw new Error('This file is still restoring its workspace owner. Try saving again.')
    }

    // Why: only autosave is blocked while suspended; explicit user saves proceed (the banner warned).
    if (
      trigger === 'autosave' &&
      (isAutosaveSuspendedForFile(liveFile) ||
        isEditorLargePasteInFlight(editorTabModelUri(state, liveFile)) ||
        holds.isHeld(state, liveFile))
    ) {
      return 'failed'
    }

    const nothingToWrite = trigger === 'autosave' ? 'failed' : 'written'
    // Why: before the flush, which could republish discarded edits; no await follows before the write.
    // Why the queued record: a rejoin since then moves the view to a record with its own epoch.
    const discarded = (): boolean => editorDiscardEpoch(request.recordId) !== request.discardEpoch
    if (discarded()) {
      return nothingToWrite
    }
    flushPendingEditorBuffer(store.getState(), fileId, trigger === 'autosave')
    // Why: edits saved by the save ahead or reloaded since the request leave nothing to write.
    const isDirty = store.getState().openFiles.find((file) => file.id === fileId)?.isDirty === true
    if (!isDirty && request.requestedDirty && trigger !== 'overwrite') {
      return nothingToWrite
    }
    const contextFor = (current: OpenFile) => {
      const latest = store.getState()
      const worktree = current.worktreeId
        ? findWorktreeById(latest.worktreesByRepo ?? {}, current.worktreeId)
        : null
      return getEditorFileOperationContext(latest, current, worktree?.path ?? null)
    }
    const initialContext = contextFor(liveFile)
    // Why: a grant must not send the buffer to a formatter or writer on this computer.
    if (
      liveFile.terminalArtifactGrantId &&
      (initialContext.target.kind !== 'environment' || !initialContext.worktreeId)
    ) {
      if (trigger === 'autosave') {
        return 'failed'
      }
      throw new Error(EDITOR_GRANT_OWNER_CHANGED_MESSAGE)
    }
    // The tab this save may still write: same file on the same owner as when it started.
    const currentWriter = (): OpenFile | 'gone' | 'moved' => {
      const current = liveEditorSaveWriter(store.getState(), fileId, recordViewIds, trigger)
      if (!current) {
        return 'gone'
      }
      return current.filePath === liveFile.filePath &&
        normalizedOwner(current) === normalizedOwner(liveFile)
        ? current
        : 'moved'
    }
    const pdfForm = editorBufferOf(store.getState(), liveFile).pdfForm
    if (pdfForm?.fields) {
      const worktree = state.getKnownWorktreeById(
        liveFile.worktreeId,
        liveFile.operationProvenance?.generation.route.executionHostId ?? undefined
      )
      if (!worktree) {
        return 'failed'
      }
      const context = getEditorFileOperationContext(state, liveFile, worktree.path)
      // Why lazy: ordinary text saves should not load the PDF worker.
      const { savePdfEditorForm } = await import('./pdf-form-save')
      const assertCurrent = (): void => {
        if (discarded()) {
          throw new EditorSaveDiscardedError()
        }
        const writer = currentWriter()
        const latest = store.getState()
        if (
          writer === 'gone' ||
          writer === 'moved' ||
          editorBufferIdForFile(writer, latest) !== identityKey ||
          editorBufferOf(latest, writer).pdfForm?.baseline !== pdfForm.baseline
        ) {
          throw new EditorSaveMovedError()
        }
        getEditorFileOperationContext(latest, writer, worktree.path)
      }
      try {
        return await savePdfEditorForm(store, liveFile, context, pdfForm, assertCurrent, () => {
          const writer = currentWriter()
          return writer === 'gone' || writer === 'moved' ? null : writer
        })
      } catch (error) {
        if (error instanceof EditorSaveMovedError) {
          return refuseMovedSave(trigger)
        }
        if (error instanceof EditorSaveDiscardedError) {
          return nothingToWrite
        }
        throw error
      }
    }
    if (pdfForm || (liveFile.mode === 'edit' && /\.pdf$/i.test(liveFile.filePath))) {
      // A PDF without a pending form draft must never reach the text writer.
      return isDirty ? 'failed' : nothingToWrite
    }
    const buffered = store.getState().editorDrafts[fileId] ?? request.fallbackContent
    const formatted = editorFormatOnSave(store, liveFile, initialContext, trigger, buffered, () => {
      if (discarded()) {
        throw new EditorSaveDiscardedError()
      }
    })
    const formattedContent = formatted ? await formatted : buffered
    // Why re-resolve: formatting can take seconds, and a rename, owner change or re-stamp may land meanwhile.
    const writer = formatted ? currentWriter() : liveFile
    if (writer === 'gone') {
      if (trigger === 'autosave') {
        return 'failed'
      }
      throw new Error('This file is no longer open for saving.')
    }
    if (writer === 'moved') {
      return refuseMovedSave(trigger)
    }
    if (
      trigger === 'autosave' &&
      hasPendingEditorBufferChange(store.getState(), fileId) &&
      writer.lastKnownDiskSignature === getDiskBaselineSignature(formattedContent)
    ) {
      return 'failed'
    }
    const fileContext = formatted ? contextFor(writer) : initialContext
    const connectionId = fileContext.connectionId
    const precondition = editorSavePrecondition(writer, trigger)
    if (precondition.kind === 'blocked') {
      setModelExternalMutation(store.getState(), fileId, 'changed')
      return 'blocked-stale'
    }
    let contentToSave = formattedContent
    if (store.getState().settings?.editorInsertFinalNewline === true && requestedFromCodeView) {
      if (discarded()) {
        return nothingToWrite
      }
      contentToSave = insertFinalNewlineBeforeSave(
        store.getState(),
        writer,
        formattedContent,
        buffered
      )
    }
    // Why: stamp before writing so useEditorExternalWatch ignores our own fs:changed echo (editor-self-write-registry).
    recordSelfWrite(
      liveFile.filePath,
      contentToSave,
      liveFile.runtimeEnvironmentId,
      connectionId || liveFile.runtimeEnvironmentId?.trim() ? SELF_WRITE_REMOTE_TTL_MS : undefined
    )
    let writeResult: FileWriteResult
    try {
      writeResult = await writeEditorSave(
        fileContext,
        writer.filePath,
        contentToSave,
        editorTabFileAccess(store.getState(), writer),
        precondition,
        // Why: a remote write awaits host checks first; a discard or move in that window must stop the bytes.
        () => {
          if (discarded()) {
            throw new EditorSaveDiscardedError()
          }
          if (currentWriter() === 'moved') {
            throw new EditorSaveMovedError()
          }
        },
        editorSaveGrant(writer, fileContext, () => store.getState())
      )
    } catch (error) {
      // Why: the self-write stamp is only valid after a real write; clear on failure so it can't suppress a real update.
      clearSelfWrite(liveFile.filePath, liveFile.runtimeEnvironmentId)
      if (error instanceof EditorSaveDiscardedError) {
        return nothingToWrite
      }
      if (error instanceof EditorSaveMovedError) {
        return refuseMovedSave(trigger)
      }
      throw error
    }
    if (!writeResult.ok) {
      clearSelfWrite(liveFile.filePath, liveFile.runtimeEnvironmentId)
      // Why: an explicit save asks the user to convert instead of pausing autosave with a notice.
      if (writeResult.diskConflict === 'not-utf8' && trigger === 'user') {
        return 'not-utf8'
      }
      markEditorSaveRefusal(
        store.getState(),
        liveEditorRecordView(store.getState(), recordViewIds) ?? liveFile,
        writeResult.diskConflict
      )
      return writeResult.diskConflict === 'not-utf8' ? 'failed' : 'blocked-stale'
    }

    if (writeResult.unchanged) {
      clearSelfWrite(liveFile.filePath, liveFile.runtimeEnvironmentId)
    }
    const savedView = liveEditorRecordView(store.getState(), recordViewIds)
    if (savedView) {
      settleEditorRecordAfterWrite(store.getState, savedView.id, contentToSave)
    } else {
      settleEditorWriteWithoutViews(store.getState(), recordViewIds, identityKey, contentToSave)
    }
    window.dispatchEvent(
      new CustomEvent<EditorFileSavedDetail>(QUIRKY_EDITOR_FILE_SAVED_EVENT, {
        detail: {
          fileId,
          content: contentToSave,
          recordViewIds: savedView
            ? editorBufferSiblingViewIds(store.getState(), savedView.id)
            : [fileId]
        }
      })
    )
    return 'written'
  }

  // A dropped record's discard epoch goes once no view or save could still hold it.
  function forgetDroppedDiscardEpochs(): void {
    const state = store.getState()
    const liveRecords = new Set(state.openFiles.map((file) => editorBufferIdOfView(state, file.id)))
    for (const recordId of discardedEditorRecordIds()) {
      if (!liveRecords.has(recordId) && slots.isIdle(recordId)) {
        forgetEditorDiscardEpoch(recordId)
      }
    }
  }

  const slots = createEditorSaveSlots(async (request) => {
    // Why: the asking view may close while this waits; the record it was queued under still saves.
    const askedView = (): OpenFile | null =>
      liveEditorSaveWriter(
        store.getState(),
        request.fileId,
        editorBufferViewIds(store.getState(), request.recordId),
        request.trigger
      )
    const asked = askedView()
    if (asked) {
      await waitForModelBaselineRestamps(store.getState(), asked)
    }
    const current = askedView()
    const view = current && editorSaveWriterView(store.getState(), current.id, request.trigger)
    if (!view) {
      return 'failed'
    }
    const viewIds = editorBufferSiblingViewIds(store.getState(), view.id)
    // Why: an edit tab, its unstaged diff and a combined-diff section can all write one file.
    return withEditorFileWriteLock(editorPathHoldKey(store.getState(), view, view.filePath), () =>
      writeSave(view.id, viewIds, request, view.filePath)
    )
  }, forgetDroppedDiscardEpochs)
  const unsubscribeRecordDrops = store.subscribe((state, prev) => {
    if (state.openFiles !== prev.openFiles) {
      forgetDroppedDiscardEpochs()
    }
  })

  const queueSave = (
    file: OpenFile,
    fallbackContent: string,
    trigger: EditorSaveTrigger = 'user'
  ): Promise<EditorSaveResult> => {
    const key = recordKeyOf(file.id)
    clearScheduledAutoSave(key)
    const requestedDirty = store
      .getState()
      .openFiles.some((tab) => tab.id === file.id && tab.isDirty)
    const discardEpoch = editorDiscardEpoch(key)
    return slots.enqueue(key, {
      fileId: file.id,
      fallbackContent,
      trigger,
      requestedDirty,
      requestedFromCodeView: isCodeViewTab(store.getState(), file),
      recordId: key,
      discardEpoch
    })
  }

  const settleFileSaves = async (fileId: string, flush = true): Promise<void> => {
    // Why: rich markdown debounces serialization, so force the pending draft out before dropping the timer.
    if (flush) {
      flushPendingEditorBuffer(store.getState(), fileId)
    }
    const key = recordKeyOf(fileId)
    clearScheduledAutoSave(key)
    await slots.settle(key)
  }

  const syncAutoSave = (): void => {
    const state = store.getState()
    holds.flagOverdue(state)
    releaseNonUtf8PausesWithoutDirtyTab(state.openFiles)
    const due = editorAutoSaveDueRecords(state, holds.isHeld)
    for (const key of Array.from(autoSaveTimers.keys())) {
      if (!due.has(key)) {
        clearScheduledAutoSave(key)
      }
    }

    const autoSaveDelayMs = normalizeAutoSaveDelayMs(state.settings?.editorAutoSaveDelayMs)
    for (const [key, { file, draft }] of due) {
      if (autoSaveTimers.has(key) && autoSaveScheduledContent.get(key) === draft) {
        continue
      }

      clearScheduledAutoSave(key)
      autoSaveScheduledContent.set(key, draft)
      const timerId = window.setTimeout(() => {
        autoSaveTimers.delete(key)
        autoSaveScheduledContent.delete(key)
        // Why: the view that scheduled may have closed while another view keeps the record open.
        const current = store.getState()
        const viewIds = new Set(editorBufferViewIds(current, key))
        const view = current.openFiles.find((openFile) => viewIds.has(openFile.id)) ?? file
        void queueSave(view, draft, 'autosave').catch((error) => {
          console.error('[editor] autosave failed', error)
        })
      }, autoSaveDelayMs)
      autoSaveTimers.set(key, timerId)
    }
  }

  const dispose = (): void => {
    for (const timerId of autoSaveTimers.values()) {
      window.clearTimeout(timerId)
    }
    autoSaveTimers.clear()
    autoSaveScheduledContent.clear()
    slots.clear()
    unsubscribeRecordDrops()
    holds.dispose()
  }

  return {
    queueSave,
    settleFileSaves,
    holdAutoSave: holds.hold,
    syncAutoSave,
    dispose
  }
}
