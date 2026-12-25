import { randomUUID } from 'node:crypto'
import { ipcMain, type BrowserWindow } from 'electron'
import type { RuntimeBrowserCommandHost } from './browser-command-contracts'
import type { BrowserTabSplitDirection } from '../../../shared/browser-tab-split-direction'
import type {
  BrowserTabCreateReply,
  BrowserTabCreateRequest,
  BrowserTabFound
} from '../../../shared/browser-tab-create-request'

export async function createBrowserTabInRenderer(
  host: Pick<RuntimeBrowserCommandHost, 'getAuthoritativeWindow'>,
  url: string,
  worktreeId: string | undefined,
  profileId: string | undefined,
  sessionPartition: string | undefined,
  activate?: boolean,
  requestedPageId?: string,
  split?: { direction: BrowserTabSplitDirection; fromTabId?: string }
): Promise<{ browserPageId: string }> {
  const win = host.getAuthoritativeWindow()
  const reply = await requestTabInRenderer(win, {
    url,
    worktreeId,
    ...(requestedPageId ? { browserPageId: requestedPageId } : {}),
    // Why: keep these undefined (not null) when no profile is chosen so the renderer still applies default-profile inheritance.
    sessionProfileId: profileId,
    sessionPartition,
    activate: activate && win.isVisible() && !win.isMinimized(),
    ...(split ? { split: split.direction, splitFromTabId: split.fromTabId } : {})
  })
  return { browserPageId: reply.browserPageId! }
}

/** Finds a page in a workspace and, with `create`, opens it in the background when it isn't there. */
export async function findOrCreateBrowserTabInRenderer(
  win: BrowserWindow,
  request: { url: string; worktreeId: string; browserPageId?: string; create: boolean }
): Promise<BrowserTabFound> {
  const { create, ...page } = request
  const { found } = await requestTabInRenderer(win, { ...page, reuse: { create } })
  if (!found) {
    throw new Error('Tab lookup went unanswered')
  }
  return found
}

function requestTabInRenderer(
  win: BrowserWindow,
  request: Omit<BrowserTabCreateRequest, 'requestId'>
): Promise<BrowserTabCreateReply> {
  const sender = win.webContents
  const requestId = randomUUID()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ipcMain.removeListener('browser:tabCreateReply', handler)
      reject(new Error('Tab creation timed out'))
    }, 10_000)

    const handler = (event: Electron.IpcMainEvent, reply: BrowserTabCreateReply): void => {
      if (event.sender !== sender || reply.requestId !== requestId) {
        return
      }
      clearTimeout(timer)
      ipcMain.removeListener('browser:tabCreateReply', handler)
      if (reply.error) {
        reject(new Error(reply.error))
      } else {
        resolve(reply)
      }
    }
    ipcMain.on('browser:tabCreateReply', handler)
    sender.send('browser:requestTabCreate', { requestId, ...request })
  })
}
