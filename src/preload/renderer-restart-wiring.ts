import type { IpcRenderer } from 'electron'
import { QUIRKY_RENDERER_UNLOAD_PREVENTED_EVENT } from '../shared/renderer-shutdown-events'
import {
  prepareRendererForAppRestart,
  type UpdaterQuitAbortRelay
} from '../shared/renderer-restart-preparation'
import type { UpdateStatus } from '../shared/update-status-types'
import {
  QUIRKY_APP_RESTART_ABORTED_EVENT,
  QUIRKY_APP_RESTART_STARTED_EVENT,
  QUIRKY_UPDATER_QUIT_AND_INSTALL_ABORTED_EVENT,
  QUIRKY_UPDATER_QUIT_AND_INSTALL_STARTED_EVENT,
  REMOTE_UPDATE_CHECKPOINT_REQUEST,
  REMOTE_UPDATE_CHECKPOINT_REPLY
} from '../shared/updater-renderer-events'

type AppRestartState = { committed: boolean; pending: boolean }
const appRestartStates = new WeakMap<EventTarget, AppRestartState>()

function appRestartState(eventTarget: EventTarget): AppRestartState {
  let state = appRestartStates.get(eventTarget)
  if (!state) {
    state = { committed: false, pending: false }
    appRestartStates.set(eventTarget, state)
  }
  return state
}

export function registerRendererRestartIpcRelays(
  ipcRenderer: Pick<IpcRenderer, 'on' | 'send'>,
  eventTarget: EventTarget,
  relay: UpdaterQuitAbortRelay,
  awaitCheckpoint: () => Promise<void>
): void {
  let pendingRemote: { id: string; cancelled: boolean } | undefined
  let preparedRemoteId: string | undefined

  ipcRenderer.on('updater:status', (_event, status: UpdateStatus) => {
    relay.handleStatus(status)
  })
  // Why: main abandons some installs without an error status, and only this tells the renderer.
  ipcRenderer.on('updater:quitAndInstallAborted', (_event, id: unknown) => {
    if (typeof id === 'string') {
      if (pendingRemote?.id === id) {
        pendingRemote.cancelled = true
      }
      if (preparedRemoteId !== id) {
        return
      }
    }
    preparedRemoteId = undefined
    relay.abort()
  })
  ipcRenderer.on(REMOTE_UPDATE_CHECKPOINT_REQUEST, (_event, id: unknown) => {
    if (typeof id !== 'string') {
      return
    }
    if (pendingRemote) {
      ipcRenderer.send(REMOTE_UPDATE_CHECKPOINT_REPLY, id, false)
      return
    }
    const request = { id, cancelled: false }
    pendingRemote = request
    void prepareAndInvokeUpdaterInstall(
      eventTarget,
      relay,
      async () => {
        if (request.cancelled) {
          throw new Error('Remote update preparation was cancelled')
        }
        preparedRemoteId = id
        ipcRenderer.send(REMOTE_UPDATE_CHECKPOINT_REPLY, id, true)
      },
      awaitCheckpoint
    )
      .catch(() => {
        if (!request.cancelled) {
          ipcRenderer.send(REMOTE_UPDATE_CHECKPOINT_REPLY, id, false)
        }
      })
      .finally(() => {
        pendingRemote = undefined
      })
  })
  ipcRenderer.on('app:restart-committed', () => {
    appRestartState(eventTarget).committed = true
  })
  ipcRenderer.on('window:unload-prevented', () => {
    // A quit veto cannot reopen a profile whose maintenance has already committed.
    if (appRestartState(eventTarget).committed) {
      return
    }
    eventTarget.dispatchEvent(new Event(QUIRKY_RENDERER_UNLOAD_PREVENTED_EVENT))
    eventTarget.dispatchEvent(new Event(QUIRKY_APP_RESTART_ABORTED_EVENT))
  })
}

export async function prepareAndInvokeUpdaterInstall(
  eventTarget: EventTarget,
  relay: Pick<UpdaterQuitAbortRelay, 'markPrepared' | 'abort'>,
  invoke: () => Promise<void>,
  awaitCheckpoint: () => Promise<void>
): Promise<void> {
  await prepareRendererForAppRestart(eventTarget, {
    startedEventName: QUIRKY_UPDATER_QUIT_AND_INSTALL_STARTED_EVENT,
    abortedEventName: QUIRKY_UPDATER_QUIT_AND_INSTALL_ABORTED_EVENT,
    awaitCheckpoint
  })
  relay.markPrepared()
  try {
    await invoke()
  } catch (error) {
    relay.abort()
    throw error
  }
}

export async function prepareAndInvokeAppRestart<T>(
  eventTarget: EventTarget,
  invoke: () => Promise<T>,
  awaitCheckpoint: () => Promise<void>,
  willRestart: (result: T) => boolean = () => true
): Promise<T> {
  const state = appRestartState(eventTarget)
  if (state.pending) {
    throw new Error('App restart preparation is already in progress')
  }
  state.pending = true
  try {
    if (!state.committed) {
      await prepareRendererForAppRestart(eventTarget, {
        startedEventName: QUIRKY_APP_RESTART_STARTED_EVENT,
        abortedEventName: QUIRKY_APP_RESTART_ABORTED_EVENT,
        awaitCheckpoint
      })
    }
    try {
      const result = await invoke()
      if (!state.committed && !willRestart(result)) {
        eventTarget.dispatchEvent(new Event(QUIRKY_APP_RESTART_ABORTED_EVENT))
      }
      return result
    } catch (error) {
      // A failed profile move can require recovery after its writer has already closed.
      if (!state.committed) {
        eventTarget.dispatchEvent(new Event(QUIRKY_APP_RESTART_ABORTED_EVENT))
      }
      throw error
    }
  } finally {
    state.pending = false
  }
}
