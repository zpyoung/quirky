import { randomUUID } from 'node:crypto'
import { ipcMain, type BrowserWindow, type IpcMainEvent } from 'electron'
import {
  LOCAL_MODULE_TRANSITION_CHANNELS,
  LocalModuleTransitionResponseSchema,
  type LocalModuleTransitionRequest
} from '../../shared/local-modules/transition'

const INSPECTION_TIMEOUT_MS = 3_000
const CHECKPOINT_TIMEOUT_MS = 25_000

type CheckPhase = Exclude<LocalModuleTransitionRequest['phase'], 'release'>

/** `drafts` asks a renderer to report only unsaved-input blockers, for routes that keep the document. */
export type LocalModuleTransitionScope = 'drafts'
type ScopedTransitionRequest = LocalModuleTransitionRequest & { scope?: LocalModuleTransitionScope }

async function checkWindow(
  window: BrowserWindow,
  phase: CheckPhase,
  scope?: LocalModuleTransitionScope
): Promise<() => void> {
  if (window.isDestroyed()) {
    throw new Error('A window closed while preparing to switch. Retry the switch.')
  }
  const contents = window.webContents
  const label = `Window ${contents.id}`
  if (contents.isDestroyed() || contents.isCrashed() || contents.isLoadingMainFrame()) {
    throw new Error(`${label} is not ready to switch renderers. Retry when it has loaded.`)
  }

  const frame = contents.mainFrame
  const url = frame.url
  const id = randomUUID()
  const { promise, resolve, reject } = Promise.withResolvers<string[]>()
  const stillCurrent = (): boolean =>
    !contents.isDestroyed() &&
    !contents.isCrashed() &&
    !frame.isDestroyed() &&
    !frame.detached &&
    contents.mainFrame === frame &&
    frame.url === url
  const release = (): void => {
    if (phase === 'checkpoint' && stillCurrent()) {
      const request: LocalModuleTransitionRequest = { id, phase: 'release' }
      frame.send(LOCAL_MODULE_TRANSITION_CHANNELS.request, request)
    }
  }
  const onReply = (event: IpcMainEvent, payload: unknown): void => {
    if (event.sender !== contents || event.senderFrame !== frame || !stillCurrent()) {
      return
    }
    const response = LocalModuleTransitionResponseSchema.safeParse(payload)
    if (response.success && response.data.id === id) {
      resolve(response.data.blockers)
    }
  }
  const onChanged = (): void => {
    reject(new Error(`${label} changed while preparing to switch. Retry the switch.`))
  }
  const onNavigation = (
    event: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>
  ): void => {
    if (event.isMainFrame && !event.isSameDocument) {
      onChanged()
    }
  }
  const timeout = setTimeout(
    () => reject(new Error(`${label} did not complete the renderer ${phase}. No switch was made.`)),
    phase === 'inspect' ? INSPECTION_TIMEOUT_MS : CHECKPOINT_TIMEOUT_MS
  )
  ipcMain.on(LOCAL_MODULE_TRANSITION_CHANNELS.response, onReply)
  contents.on('did-start-navigation', onNavigation)
  contents.once('destroyed', onChanged)
  contents.once('render-process-gone', onChanged)
  try {
    const request: ScopedTransitionRequest = { id, phase, ...(scope ? { scope } : {}) }
    frame.send(LOCAL_MODULE_TRANSITION_CHANNELS.request, request)
    const blockers = await promise
    if (blockers.length > 0) {
      throw new Error(`${label}: ${blockers.join('\n')}`)
    }
    return release
  } catch (error) {
    release()
    throw error
  } finally {
    clearTimeout(timeout)
    ipcMain.off(LOCAL_MODULE_TRANSITION_CHANNELS.response, onReply)
    contents.off('did-start-navigation', onNavigation)
    contents.off('destroyed', onChanged)
    contents.off('render-process-gone', onChanged)
  }
}

/** The mode owner checks again after native approval, then releases this lease after navigation or cancellation. */
export async function checkLocalModuleTransition(
  windows: readonly BrowserWindow[],
  phase: CheckPhase,
  scope?: LocalModuleTransitionScope
): Promise<() => void> {
  const results = await Promise.allSettled(
    windows.map((window) => checkWindow(window, phase, scope))
  )
  const blockers: string[] = []
  const releases: (() => void)[] = []
  for (const result of results) {
    if (result.status === 'fulfilled') {
      releases.push(result.value)
    } else {
      blockers.push(result.reason instanceof Error ? result.reason.message : String(result.reason))
    }
  }
  const release = (): void => {
    for (const cancel of releases) {
      cancel()
    }
  }
  if (blockers.length > 0) {
    release()
    throw new Error(blockers.join('\n'))
  }
  return release
}
