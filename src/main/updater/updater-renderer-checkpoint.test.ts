import { EventEmitter } from 'node:events'
import { ipcMain, type WebContents } from 'electron'
import { afterEach, expect, it, vi } from 'vitest'
import {
  REMOTE_UPDATE_CHECKPOINT_REPLY,
  REMOTE_UPDATE_CHECKPOINT_REQUEST
} from '../../shared/updater-renderer-events'
import { prepareDesktopForRemoteUpdate } from './updater-renderer-checkpoint'

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return { ipcMain: new EventEmitter() }
})

function renderer() {
  const window = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    isCrashed: () => false,
    isLoadingMainFrame: () => false,
    mainFrame: {},
    send: vi.fn<(channel: string, requestId: string) => void>()
  })
  // SAFETY: the fixture supplies every WebContents property the relay reads.
  const contents = window as unknown as WebContents
  return { window, contents, send: window.send }
}

afterEach(() => vi.useRealTimers())

it('only accepts the request’s own main-frame acknowledgement', async () => {
  const { window, contents, send } = renderer()
  const prepared = vi.fn()
  const pending = prepareDesktopForRemoteUpdate(contents).then(prepared)
  const id = send.mock.calls.find(([channel]) => channel === REMOTE_UPDATE_CHECKPOINT_REQUEST)?.[1]
  const reply = (sender: unknown, senderFrame: unknown, requestId: unknown): void => {
    ipcMain.emit(REMOTE_UPDATE_CHECKPOINT_REPLY, { sender, senderFrame }, requestId, true)
  }
  reply({}, window.mainFrame, id)
  reply(contents, {}, id)
  reply(contents, window.mainFrame, 'a different attempt')
  await Promise.resolve()
  expect(prepared).not.toHaveBeenCalled()

  reply(contents, window.mainFrame, id)
  await pending
  expect(prepared).toHaveBeenCalledOnce()
})

it.each(['did-start-loading', 'render-process-gone', 'timeout'] as const)(
  'refuses an interrupted renderer checkpoint: %s',
  async (failure) => {
    vi.useFakeTimers()
    const { window, contents, send } = renderer()
    const pending = prepareDesktopForRemoteUpdate(contents)
    const refused = expect(pending).rejects.toThrow('could not back up unsaved changes')
    if (failure === 'timeout') {
      await vi.runOnlyPendingTimersAsync()
    } else {
      window.emit(failure)
    }
    await refused
    const id = send.mock.calls[0]?.[1]
    expect(send).toHaveBeenLastCalledWith('updater:quitAndInstallAborted', id)
  }
)
