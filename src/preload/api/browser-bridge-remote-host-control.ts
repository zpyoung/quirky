import { ipcRenderer } from 'electron'
import {
  DESKTOP_BROWSER_BRIDGE_LIST_STOPPED_HOSTS_CHANNEL,
  DESKTOP_BROWSER_BRIDGE_SET_HOST_STOPPED_CHANNEL,
  type DesktopBrowserBridgeController
} from '../../shared/desktop-browser-bridge-host-control-contract'
import type { BrowserAgentPresenceApi } from './browser-agent-presence-api'

export const browserRemoteHostControlApi = {
  listStoppedRemoteHosts: (): Promise<DesktopBrowserBridgeController[]> =>
    ipcRenderer.invoke(DESKTOP_BROWSER_BRIDGE_LIST_STOPPED_HOSTS_CHANNEL),
  setRemoteHostStopped: (targetId: string, stopped: boolean): Promise<void> =>
    ipcRenderer.invoke(DESKTOP_BROWSER_BRIDGE_SET_HOST_STOPPED_CHANNEL, targetId, stopped)
} satisfies Pick<BrowserAgentPresenceApi, 'listStoppedRemoteHosts' | 'setRemoteHostStopped'>
