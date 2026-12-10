export const DESKTOP_BROWSER_BRIDGE_LIST_STOPPED_HOSTS_CHANNEL = 'browser:listStoppedRemoteHosts'
export const DESKTOP_BROWSER_BRIDGE_SET_HOST_STOPPED_CHANNEL = 'browser:setRemoteHostStopped'

export type DesktopBrowserBridgeController = {
  targetId: string
  hostLabel: string
}
