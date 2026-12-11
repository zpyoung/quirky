import { randomUUID } from 'node:crypto'
import type { BrowserWindow, IpcMainEvent } from 'electron'
import type { ExecutionHostId } from '../../../shared/execution-host'
import { getRuntimeDesktopSurface } from '../runtime-desktop-surface'
import { PublicRpcError } from '../rpc/public-rpc-error'
import { UiStateSnapshotSchema, type UiStateSnapshot } from '../../../shared/public-rpc/ui-state'

export const UI_RENDERER_REQUEST_TIMEOUT_MS = 10_000
const UI_TAB_CREATE_TIMEOUT_MS = 50_000

export type RendererActionRequest = {
  actionId: string
  worktreeId?: string
  /** Host that owns `worktreeId`; absent from an older main, in which case the renderer cannot disambiguate. */
  hostId?: ExecutionHostId
  probeOnly?: boolean
}

export type RendererActionReply = { claimed: boolean; reason?: string; tabId?: string }

function requestFromRenderer<TReply extends { requestId: string }>(
  win: BrowserWindow,
  channels: { request: string; reply: string },
  payload: Record<string, unknown>,
  timeoutMs = UI_RENDERER_REQUEST_TIMEOUT_MS
): Promise<TReply> {
  const sender = win.webContents
  const requestId = randomUUID()
  return new Promise<TReply>((resolve, reject) => {
    const timer = setTimeout(() => {
      getRuntimeDesktopSurface().removeIpcListener(channels.reply, handler)
      reject(
        new PublicRpcError(
          'timeout',
          'renderer_timeout',
          [{ command: 'quirky ui state', why: 'check the window is responsive' }],
          undefined,
          'the app window did not answer in time'
        )
      )
    }, timeoutMs)

    const handler = (event: IpcMainEvent, reply: TReply): void => {
      if (event.sender !== sender || reply.requestId !== requestId) {
        return
      }
      clearTimeout(timer)
      getRuntimeDesktopSurface().removeIpcListener(channels.reply, handler)
      resolve(reply)
    }
    getRuntimeDesktopSurface().onIpc(channels.reply, handler)
    sender.send(channels.request, { requestId, ...payload })
  })
}

/** Asks the renderer to run (or, with `probeOnly`, only check) one app action. */
export async function requestRendererAction(
  win: BrowserWindow,
  request: RendererActionRequest
): Promise<RendererActionReply> {
  const reply = await requestFromRenderer<{ requestId: string } & RendererActionReply>(
    win,
    { request: 'ui:requestAction', reply: 'ui:actionReply' },
    { ...request },
    !request.probeOnly && request.actionId.startsWith('tab.new')
      ? UI_TAB_CREATE_TIMEOUT_MS
      : UI_RENDERER_REQUEST_TIMEOUT_MS
  )
  return {
    claimed: reply.claimed,
    ...(reply.reason === undefined ? {} : { reason: reply.reason }),
    ...(typeof reply.tabId === 'string' && reply.tabId.length > 0 ? { tabId: reply.tabId } : {})
  }
}

/** Asks the renderer what the user is looking at. */
export async function requestRendererUiState(win: BrowserWindow): Promise<UiStateSnapshot> {
  const reply = await requestFromRenderer<{ requestId: string; state: UiStateSnapshot }>(
    win,
    { request: 'ui:requestState', reply: 'ui:stateReply' },
    {}
  )
  return UiStateSnapshotSchema.parse(reply.state)
}
