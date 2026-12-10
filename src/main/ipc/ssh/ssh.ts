import { ipcMain, type BrowserWindow } from 'electron'
import type { Store } from '../../persistence'
import { SshConnectionStore } from '../../ssh/connection/ssh-connection-store'
import { awaitSignInForCredentialHosts } from './ssh-sign-in-requirement'
import { SshConnectionManager } from '../../ssh/connection/ssh-connection-manager'
import { SshPortForwardManager } from '../../ssh/port-forwarding/ssh-port-forward'
import { Ssh2PortForwardProvider } from '../../ssh/port-forwarding/ssh2-port-forward-provider'
import { SystemSshPortForwardProvider } from '../../ssh/port-forwarding/system-ssh-port-forward-provider'
import { quitTeardownStartGate } from '../../quit-teardown-start-gate'
import {
  getSshTargetRegistryStore,
  setSshConnectionManagerResolver,
  setSshTargetMutations,
  setSshTargetRegistryHandlers,
  setSshTargetRegistryStore
} from '../../ssh/targets/ssh-target-registry'

import { registerSshBrowseHandler } from './ssh-browse'
import { registerCredentialHandler } from './ssh-passphrase'
import type { QuirkyRuntimeService } from '../../runtime/quirky-runtime'
import {
  initializeSshConnectionGenerationSession,
  resetSshConnectionGenerations
} from '../../ssh/connection/ssh-connection-generation'
import { resetSshProviderAuthorities } from '../../ssh/ssh-provider-authority'
import { installManagedQuirkydStartStatus } from '../runtime-environments/runtime-environment-managed-tunnel'
import {
  connectInFlight,
  credentialRequestedForTarget,
  testConnectionProbes,
  testingTargets
} from './ssh-connect-attempt-registry'
import { createSshConnectionCallbacks } from './ssh-connection-state-callbacks'
import { resetSshCredentialDeclinesForTests } from '../../ssh/ssh-credential-decline'
import { resetSshUserDisconnectsForTests } from '../../ssh/ssh-user-disconnect'
import { registerSshConnectionHandlers } from './ssh-connection-handlers'
import { registerPlainSshTerminalHandlers } from './plain-ssh-terminal-handlers'
import {
  registerPowerMonitorReconnect,
  unregisterPowerMonitorReconnect
} from './ssh-host-sleep-reconnect'
import {
  connectionManager,
  getCurrentMainWindow,
  portForwardManager,
  setConnectionManager,
  setCurrentGetMainWindow,
  setCurrentRuntime,
  setPersistedStore,
  setPortForwardManager
} from './ssh-ipc-context'
import { registerSshPortForwardHandlers } from './ssh-port-forward-handlers'
import { persistPortForwards } from './ssh-port-forward-persistence'
import { recordForwardFailure } from './ssh-port-forward-unrestored'
import { restoreManagedHostPortForwards } from './ssh-managed-port-forward-restore'
import { broadcastPortForwards } from './ssh-renderer-broadcast'
import { resetSshShutdownDrain } from './ssh-shutdown-drain'
import { registerSshTargetCrudHandlers } from './ssh-target-crud-handlers'
import { targetLifecycleInFlight } from './ssh-target-lifecycle-queue'
import {
  holdLaunchReconnectOptOuts,
  resetLaunchReconnectOptOutsForTests
} from './ssh-host-user-disconnect'
import { disposeQuirkydManagedTunnels } from '../../managed-server/lifecycle/quirkyd-managed-tunnel'
import { retainUnretainedQuirkydMigrationSources } from '../../ssh/quirkyd-migration-source-retention'
import { reconcileManagedQuirkydSshTargets } from '../../ssh/quirkyd-retained-source'
import { installQuirkydMigrationScrollbackRetention } from '../../ssh/quirkyd-migration-scrollback-retention-wiring'
import { getAppEnvironment } from '../../../shared/app-environment'
import {
  onLastBridgedTerminalExit,
  retryMoveAfterLastBridgedExit
} from '../../ssh/legacy-relay/legacy-relay-move-retry'
import {
  getSshHostServerStatus,
  isSshHostKeptForBridgedTerminals,
  setSshHostServedListener
} from '../../ssh/ssh-host-server-status'
import { connectTarget } from './ssh-connect-flow'
import { registerLegacyRelayBridgeIpc } from '../../ssh/legacy-relay/legacy-relay-bridge-ipc'
import {
  disposeDesktopBrowserBridge,
  installDesktopBrowserBridge
} from '../desktop-browser-bridge-wiring'

const SSH_IPC_CHANNELS = [
  'ssh:listTargets',
  'ssh:listRemovedTargetLabels',
  'ssh:addTarget',
  'ssh:updateTarget',
  'ssh:removeTarget',
  'ssh:checkRemoveTarget',
  'ssh:importConfig',
  'ssh:listConfigHosts',
  'ssh:resolveConfigHost',
  'ssh:connect',
  'ssh:disconnect',
  'ssh:getState',
  'ssh:needsPassphrasePrompt',
  'ssh:testConnection',
  'ssh:addPortForward',
  'ssh:ensurePortForward',
  'ssh:updatePortForward',
  'ssh:removePortForward',
  'ssh:listPortForwards',
  'ssh:listUnrestoredPortForwards',
  'ssh:removeSavedPortForward',
  'ssh:listDetectedPorts'
] as const

export function registerSshHandlers(
  store: Store,
  getMainWindow: () => BrowserWindow | null,
  runtime?: QuirkyRuntimeService
): { connectionManager: SshConnectionManager; sshStore: SshConnectionStore } {
  initializeSshConnectionGenerationSession()
  // Why: macOS re-activation re-calls this with a new BrowserWindow; ipcMain.handle() throws on a duplicate channel, so remove prior handlers first.
  for (const ch of SSH_IPC_CHANNELS) {
    ipcMain.removeHandler(ch)
  }

  setCurrentGetMainWindow(getMainWindow)
  setCurrentRuntime(runtime)
  setSshTargetRegistryStore(new SshConnectionStore(store))
  setPersistedStore(store)
  reconcileManagedQuirkydSshTargets(getAppEnvironment().getPath('userData'), store)
  void retainUnretainedQuirkydMigrationSources(getAppEnvironment().getPath('userData'), store)
  installQuirkydMigrationScrollbackRetention(getAppEnvironment().getPath('userData'), store)
  installManagedQuirkydStartStatus()

  registerCredentialHandler()

  const callbacks = createSshConnectionCallbacks()
  if (connectionManager) {
    connectionManager.setCallbacks(callbacks)
  } else {
    setConnectionManager(new SshConnectionManager(callbacks))
    // Why only here: a window re-registration must not re-gate a host the user already signed in to.
    awaitSignInForCredentialHosts(getSshTargetRegistryStore()!)
    holdLaunchReconnectOptOuts(getSshTargetRegistryStore()!.listTargets())
  }
  setPortForwardManager(
    portForwardManager ??
      new SshPortForwardManager({}, [
        new Ssh2PortForwardProvider(),
        new SystemSshPortForwardProvider()
      ])
  )
  portForwardManager!.setCallbacks({
    onForwardClosed: (entry, reason) => {
      if (reason.kind === 'unexpected-exit') {
        console.warn(
          `[ssh] Port forward ${entry.localPort} → ${entry.remoteHost}:${entry.remotePort} closed unexpectedly${
            reason.detail ? `: ${reason.detail}` : ''
          }`
        )
        // An ssh that starts and later dies backs off like one that never started.
        recordForwardFailure(
          entry.connectionId,
          entry,
          reason.detail ?? 'exited unexpectedly',
          'exit'
        )
      }
      persistPortForwards(entry.connectionId)
      broadcastPortForwards(getCurrentMainWindow, entry.connectionId)
    }
  })
  // Every served status restores saved forwards, whichever path brought the host up.
  setSshHostServedListener((targetId) => void restoreManagedHostPortForwards(targetId))
  registerPowerMonitorReconnect(() => getAppEnvironment().getPath('userData'))
  registerSshBrowseHandler(() => connectionManager)
  setSshConnectionManagerResolver(() => connectionManager)

  registerSshTargetCrudHandlers()
  registerSshConnectionHandlers()
  registerSshPortForwardHandlers()
  registerPlainSshTerminalHandlers()
  // COMPAT(legacy-relay-bridge): terminals an older Quirky's relay still runs.
  registerLegacyRelayBridgeIpc({
    store,
    getMainWindow: getCurrentMainWindow,
    connection: (targetId) => connectionManager?.getConnection(targetId) ?? null,
    runtime: () => runtime ?? null
  })
  // COMPAT(legacy-relay-bridge): the move waited only on those terminals; finish it.
  onLastBridgedTerminalExit(
    (targetId) =>
      void retryMoveAfterLastBridgedExit(targetId, {
        waitingOnBridgedTerminals: (id) =>
          connectionManager?.getState(id)?.status === 'connected' &&
          isSshHostKeptForBridgedTerminals(getSshHostServerStatus(id)),
        connectInFlight: (id) => connectInFlight.get(id)?.promise,
        connect: (id) => connectTarget(id, { quiet: true })
      })
  )

  if (runtime) {
    installDesktopBrowserBridge({
      userDataPath: getAppEnvironment().getPath('userData'),
      runtime,
      getMainWindow: getCurrentMainWindow,
      getConnectionManager: () => connectionManager
    })
  }

  return {
    connectionManager: connectionManager!,
    sshStore: getSshTargetRegistryStore() as SshConnectionStore
  }
}

export async function resetSshHandlerStateForTests(): Promise<void> {
  unregisterPowerMonitorReconnect()
  for (const ch of SSH_IPC_CHANNELS) {
    ipcMain.removeHandler(ch)
  }
  ipcMain.removeHandler('ssh:submitCredential')

  connectInFlight.clear()
  targetLifecycleInFlight.clear()
  resetSshConnectionGenerations()
  resetSshProviderAuthorities()
  testingTargets.clear()
  testConnectionProbes.clear()
  credentialRequestedForTarget.clear()
  resetSshCredentialDeclinesForTests()
  resetSshUserDisconnectsForTests()
  resetLaunchReconnectOptOutsForTests()
  quitTeardownStartGate.resetForTests()
  resetSshShutdownDrain()

  disposeDesktopBrowserBridge()
  await connectionManager?.disconnectAll()
  disposeQuirkydManagedTunnels()
  portForwardManager?.dispose()
  setConnectionManager(null)
  setSshConnectionManagerResolver(null)
  setPortForwardManager(null)
  setSshTargetRegistryStore(null)
  setPersistedStore(null)
  setSshTargetRegistryHandlers({ connect: null, getState: null })
  setSshTargetMutations(null)
  setCurrentGetMainWindow(() => null)
  setCurrentRuntime(undefined)
}

export function getSshConnectionStore(): SshConnectionStore | null {
  return getSshTargetRegistryStore()
}
