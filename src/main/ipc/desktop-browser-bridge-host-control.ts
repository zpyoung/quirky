import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import {
  DESKTOP_BROWSER_BRIDGE_LIST_STOPPED_HOSTS_CHANNEL,
  DESKTOP_BROWSER_BRIDGE_SET_HOST_STOPPED_CHANNEL,
  type DesktopBrowserBridgeController
} from '../../shared/desktop-browser-bridge-host-control-contract'
import type { Store } from '../persistence'
import { requestDesktopBrowserBridgeReconcile } from './desktop-browser-bridge-reconcile'

type HostControlStore = Pick<
  Store,
  'getSshTargets' | 'getSshTarget' | 'updateSshTarget' | 'flushPendingOrThrowAsync'
>

export function registerDesktopBrowserBridgeHostControlIpc(
  getMainWindow: () => BrowserWindow | null,
  getStore: () => HostControlStore | null
): () => void {
  const authorize = (event: IpcMainInvokeEvent): HostControlStore => {
    const window = getMainWindow()
    if (
      !window ||
      window.isDestroyed() ||
      window.webContents !== event.sender ||
      !event.senderFrame ||
      event.senderFrame !== event.sender.mainFrame
    ) {
      throw new Error('SSH browser control can only be managed by the desktop window.')
    }
    const store = getStore()
    if (!store) {
      throw new Error('The SSH host settings are not available.')
    }
    return store
  }

  ipcMain.handle(DESKTOP_BROWSER_BRIDGE_LIST_STOPPED_HOSTS_CHANNEL, (event) => {
    const hosts: DesktopBrowserBridgeController[] = []
    for (const target of authorize(event).getSshTargets()) {
      if (target.desktopBrowserControlStopped === true) {
        hosts.push({ targetId: target.id, hostLabel: target.label })
      }
    }
    return hosts
  })
  ipcMain.handle(
    DESKTOP_BROWSER_BRIDGE_SET_HOST_STOPPED_CHANNEL,
    async (event, targetId: unknown, stopped: unknown): Promise<void> => {
      const store = authorize(event)
      if (typeof targetId !== 'string' || !targetId || typeof stopped !== 'boolean') {
        throw new Error('Invalid SSH browser control update.')
      }
      const target = store.getSshTarget(targetId)
      if (!target) {
        throw new Error('The SSH host no longer exists.')
      }
      if ((target.desktopBrowserControlStopped === true) !== stopped) {
        store.updateSshTarget(targetId, {
          desktopBrowserControlStopped: stopped ? true : undefined
        })
      }
      // Revoke the attachment before waiting for the profile write.
      requestDesktopBrowserBridgeReconcile()
      await store.flushPendingOrThrowAsync({ drainToStableGeneration: false })
    }
  )
  return () => {
    ipcMain.removeHandler(DESKTOP_BROWSER_BRIDGE_LIST_STOPPED_HOSTS_CHANNEL)
    ipcMain.removeHandler(DESKTOP_BROWSER_BRIDGE_SET_HOST_STOPPED_CHANNEL)
  }
}
