import path from 'node:path'
import { test, expect } from './helpers/quirky-app'
import {
  REMOTE_UPDATE_CHECKPOINT_REPLY,
  REMOTE_UPDATE_CHECKPOINT_REQUEST
} from '../../src/shared/updater-renderer-events'
import { workspaceSessionStateSchema } from '../../src/shared/workspace-session-schema'
import { readPersistedProfileState } from './helpers/persisted-profile-state'

// Only the prefix is contract: the checkpoint error appends the swallowed persist
// cause (STA-5505), whose wording belongs to whatever threw.
const CHECKPOINT_ERROR_PREFIX = 'Renderer shutdown checkpoint was not completed: '

// The null url is injected, never hydrated: the desktop session schema drops such a row, and
// no other arrival path carries browserUrlHistory at all (paired web reads it unvalidated but
// has no producer — STA-5668 follow-up). It is just a deterministic snapshot-build failure.
const CORRUPT_HISTORY_ENTRY = { url: null, title: 'corrupt persisted history', lastVisitedAt: 0 }

test('recovers update install from a corrupt clean session but preserves dirty drafts', async ({
  quirkyPage,
  testRepoPath
}) => {
  const fallbackLogs: string[] = []
  quirkyPage.on('console', (message) => {
    if (message.text().includes('Full renderer session snapshot failed; using durable session')) {
      fallbackLogs.push(message.text())
    }
  })

  const dirtyResult = await quirkyPage.evaluate(
    async ({ filePath, worktreeId, corruptEntry }) => {
      const store = window.__store
      if (!store) {
        throw new Error('window.__store is not available')
      }
      const state = store.getState()
      const originalHistory = state.browserUrlHistory
      state.browserUrlHistory = [corruptEntry] as unknown as typeof state.browserUrlHistory
      const fileId = state.openFile({
        filePath,
        relativePath: 'checkpoint-draft.txt',
        worktreeId,
        language: 'plaintext',
        mode: 'edit'
      })
      state.setEditorDraft(fileId, 'unsaved draft')
      state.markFileDirty(fileId, true)

      try {
        await window.api.updater.quitAndInstall()
        return null
      } catch (error) {
        return String((error as Error)?.message ?? error)
      } finally {
        state.markFileDirty(fileId, false)
        state.closeFile(fileId)
        state.browserUrlHistory = originalHistory
      }
    },
    {
      filePath: path.join(testRepoPath, 'checkpoint-draft.txt'),
      worktreeId: await quirkyPage.evaluate(
        () => window.__store?.getState().activeWorktreeId ?? ''
      ),
      corruptEntry: CORRUPT_HISTORY_ENTRY
    }
  )

  expect(dirtyResult).toContain(CHECKPOINT_ERROR_PREFIX)
  // Pin the cause to the corrupt row, not just any named failure; only the member name
  // survives V8 rewording of "Cannot read properties of null".
  expect(dirtyResult).toContain('toLowerCase')

  const cleanResult = await quirkyPage.evaluate(async (corruptEntry) => {
    const store = window.__store
    if (!store) {
      throw new Error('window.__store is not available')
    }
    const state = store.getState()
    const originalHistory = state.browserUrlHistory
    state.browserUrlHistory = [corruptEntry] as unknown as typeof state.browserUrlHistory
    try {
      await window.api.updater.quitAndInstall()
      return 'continued'
    } catch (error) {
      return String((error as Error)?.message ?? error)
    } finally {
      state.browserUrlHistory = originalHistory
    }
  }, CORRUPT_HISTORY_ENTRY)

  expect(cleanResult).toBe('continued')
  expect(fallbackLogs).toHaveLength(1)
})

test('acknowledges a remote update checkpoint only after the unsaved editor draft is durable', async ({
  electronApp,
  quirkyPage,
  testRepoPath
}) => {
  const draft = 'unsaved text for remote update checkpoint'
  const relativePath = 'remote-update-draft.txt'
  const worktreeId = await quirkyPage.evaluate(
    ({ draft, relativePath, filePath }) => {
      const state = window.__store?.getState()
      if (!state?.activeWorktreeId) {
        throw new Error('No active workspace for the draft')
      }
      const fileId = state.openFile({
        filePath,
        relativePath,
        worktreeId: state.activeWorktreeId,
        language: 'plaintext',
        mode: 'edit'
      })
      state.setEditorDraft(fileId, draft)
      state.markFileDirty(fileId, true)
      return state.activeWorktreeId
    },
    { draft, relativePath, filePath: path.join(testRepoPath, relativePath) }
  )

  const { ok, userDataDir } = await electronApp.evaluate(
    async ({ app, BrowserWindow, ipcMain }, { requestChannel, replyChannel, url }) => {
      const contents = BrowserWindow.getAllWindows().find(
        (win) => win.webContents.getURL() === url
      )?.webContents
      if (!contents) {
        throw new Error('No desktop renderer for update checkpoint')
      }
      const id = 'remote-update-checkpoint-e2e'
      const { promise, resolve, reject } = Promise.withResolvers<boolean>()
      const onReply = (event: Electron.IpcMainEvent, replyId: unknown, ok: unknown): void => {
        if (event.sender === contents && replyId === id) {
          resolve(ok === true)
        }
      }
      ipcMain.on(replyChannel, onReply)
      const deadline = setTimeout(() => reject(new Error('No renderer checkpoint reply')), 15_000)
      try {
        contents.send(requestChannel, id)
        return { ok: await promise, userDataDir: app.getPath('userData') }
      } finally {
        clearTimeout(deadline)
        ipcMain.removeListener(replyChannel, onReply)
        contents.send('updater:quitAndInstallAborted', id)
      }
    },
    {
      requestChannel: REMOTE_UPDATE_CHECKPOINT_REQUEST,
      replyChannel: REMOTE_UPDATE_CHECKPOINT_REPLY,
      url: quirkyPage.url()
    }
  )

  expect(ok).toBe(true)
  const profile = readPersistedProfileState(userDataDir)
  const session = workspaceSessionStateSchema.parse(profile.workspaceSession)
  expect(session.openFilesByWorktree?.[worktreeId]).toContainEqual(
    expect.objectContaining({ relativePath, dirtyDraftContent: draft })
  )
  await quirkyPage.evaluate(
    ({ relativePath }) => {
      const state = window.__store?.getState()
      const file = state?.openFiles.find((entry) => entry.relativePath === relativePath)
      if (file) {
        state?.markFileDirty(file.id, false)
        state?.closeFile(file.id)
      }
    },
    { relativePath }
  )
})
