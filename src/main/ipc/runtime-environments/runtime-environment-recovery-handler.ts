import { ipcMain } from 'electron'
import { reverifyLocalBrowserWebRtcPolicies } from '../../browser/local-browser-webrtc-policy'
import { retryRemoteRuntimeSharedControlConnectionsNow } from './runtime-environment-request-connections'
import { retrySshConnectionsAfterNetworkReturn } from '../ssh/ssh-host-sleep-reconnect'

const RETRY_CONNECTIONS_NOW_CHANNEL = 'runtimeEnvironments:retryConnectionsNow'

export function registerRuntimeEnvironmentRecoveryHandler(): void {
  ipcMain.removeHandler(RETRY_CONNECTIONS_NOW_CHANNEL)
  ipcMain.handle(RETRY_CONNECTIONS_NOW_CHANNEL, () => {
    retryRemoteRuntimeSharedControlConnectionsNow()
    reverifyLocalBrowserWebRtcPolicies()
    retrySshConnectionsAfterNetworkReturn()
  })
}
