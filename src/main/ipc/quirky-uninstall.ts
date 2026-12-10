import { homedir } from 'node:os'
import { app, ipcMain, shell } from 'electron'
import {
  QUIRKY_UNINSTALL_STEPS,
  type QuirkyUninstallFinishAction,
  type QuirkyUninstallPlan,
  type QuirkyUninstallRunStepArgs
} from '../../shared/uninstall/quirky-uninstall-types'
import type { Store } from '../persistence'
import { resolveQuirkyInstallIdentity } from '../uninstall/quirky-install-identity'
import {
  buildQuirkyUninstallPlan,
  runQuirkyUninstallStep,
  type QuirkyUninstallHost
} from '../uninstall/quirky-uninstall-cleanup'
import {
  listQuirkyUninstallSshHosts,
  removeQuirkyUninstallSshHostHooks
} from '../uninstall/quirky-uninstall-ssh-hosts'
import { readLocalCliInstallStatus, removeLocalCliRegistration } from './cli'

async function createHost(store: Store): Promise<QuirkyUninstallHost> {
  const userDataPath = app.getPath('userData')
  return {
    homeDir: homedir(),
    userDataPath,
    uid: process.getuid?.() ?? 0,
    identity: await resolveQuirkyInstallIdentity({
      isPackaged: app.isPackaged,
      exePath: app.getPath('exe'),
      homeDir: homedir()
    }),
    disableAgentStatusHooks: async () => {
      await store.updateSettingsAndFlush(
        { agentStatusHooksEnabled: false },
        { notifyListeners: true }
      )
    },
    getCliStatus: readLocalCliInstallStatus,
    removeCli: removeLocalCliRegistration,
    listHosts: () => listQuirkyUninstallSshHosts(userDataPath),
    removeHostHooks: (hostId) => removeQuirkyUninstallSshHostHooks(userDataPath, hostId)
  }
}

/** Registers the Uninstall section's channels; steps update the plan the renderer last read. */
export function registerQuirkyUninstallHandlers(store: Store): void {
  ipcMain.removeHandler('quirkyUninstall:getPlan')
  ipcMain.removeHandler('quirkyUninstall:runStep')
  ipcMain.removeHandler('quirkyUninstall:finish')

  let current: QuirkyUninstallPlan | null = null

  ipcMain.handle('quirkyUninstall:getPlan', async (): Promise<QuirkyUninstallPlan> => {
    current = await buildQuirkyUninstallPlan(await createHost(store))
    return current
  })

  ipcMain.handle(
    'quirkyUninstall:runStep',
    async (_event, args: QuirkyUninstallRunStepArgs): Promise<QuirkyUninstallPlan> => {
      if (!QUIRKY_UNINSTALL_STEPS.includes(args?.step)) {
        throw new Error(`Unknown uninstall step: ${String(args?.step)}`)
      }
      const only = Array.isArray(args.only)
        ? args.only.filter((id): id is string => typeof id === 'string')
        : undefined
      const host = await createHost(store)
      current = await runQuirkyUninstallStep(
        current ?? (await buildQuirkyUninstallPlan(host)),
        args.step,
        host,
        only
      )
      return current
    }
  )

  ipcMain.handle(
    'quirkyUninstall:finish',
    async (_event, action: QuirkyUninstallFinishAction): Promise<void> => {
      if (action === 'reveal-app') {
        const appPath = current?.appPath ?? (await createHost(store)).identity.appPath
        if (appPath) {
          shell.showItemInFolder(appPath)
        }
        return
      }
      if (action === 'quit') {
        app.quit()
      }
    }
  )
}
