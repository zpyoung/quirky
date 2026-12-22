import { BrowserWindow, ipcMain, protocol } from 'electron'
import { z } from 'zod'
import type { Store } from '../persistence'
import type { PluginService } from '../plugins/plugin-service'
import { listPluginChatViews } from '../plugins/plugin-chat-view-list'
import { handlePluginViewRequest } from '../plugins/plugin-chat-view-protocol'
import { setMountedPluginViews } from '../plugins/plugin-view-freeze-recovery'
import { isRecord } from '../../shared/agent-status-child-work-value-guards'
import {
  PLUGIN_VIEW_SCHEME,
  pluginChatViewMountsSchema,
  type PluginChatViewListEntry
} from '../../shared/plugins/plugin-chat-view'

const viewKeySchema = z.string().min(1).max(512)

// The settings that change what the list says.
const LIST_SETTINGS = [
  'chatPluginEnabled',
  'pluginApprovals',
  'pluginViewsOff',
  'pluginConsents',
  'disabledPlugins'
] as const

const inPluginRecovery = (): boolean => process.env.QUIRKY_PLUGIN_RECOVERY === '1'

/** Serves approved view files. Registered before the plugin service exists, so it asks each time. */
export function installPluginViewProtocolHandler(service: () => PluginService | null): void {
  protocol.handle(PLUGIN_VIEW_SCHEME, (request) =>
    handlePluginViewRequest(
      request,
      async (contentHash, path) =>
        (await service()?.approvals.readViewFile(contentHash, path)) ?? null
    )
  )
}

function removeOffEntries(store: Store, viewKeys: readonly string[]): void {
  const current = store.getSettings().pluginViewsOff
  if (!isRecord(current) || !viewKeys.some((viewKey) => Object.hasOwn(current, viewKey))) {
    return
  }
  const pluginViewsOff = { ...current }
  for (const viewKey of viewKeys) {
    delete pluginViewsOff[viewKey]
  }
  store.updateSettings({ pluginViewsOff }, { notifyListeners: true })
}

/** The window's view of this computer's plugin chat views. Desktop only: no RPC answers these, so a
 *  paired host can't supply a view and a paired device can't turn one on. */
export function registerPluginChatViewHandlers(store: Store, pluginService: PluginService): void {
  const list = async (): Promise<PluginChatViewListEntry[]> => {
    if (inPluginRecovery() || store.getSettings().chatPluginEnabled === false) {
      return []
    }
    await pluginService.whenReady()
    const rows = await pluginService.approvals.rows()
    const { views, staleOff } = listPluginChatViews({
      discovered: pluginService.getDiscovered(),
      rows,
      approvedView: (viewKey) => pluginService.approvals.approvedView(viewKey),
      off: store.getSettings().pluginViewsOff ?? {}
    })
    removeOffEntries(store, staleOff)
    return views
  }
  const announce = (): void => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) {
        window.webContents.send('plugins:chatViewsChanged')
      }
    }
  }

  ipcMain.handle('plugins:chatViews', list)
  ipcMain.handle('plugins:chatViewsInRecovery', inPluginRecovery)
  ipcMain.handle('plugins:setMountedChatViews', (event, args: unknown) => {
    setMountedPluginViews(event.sender.id, pluginChatViewMountsSchema.parse(args))
  })
  ipcMain.handle('plugins:turnOnChatView', (_event, args: unknown) => {
    removeOffEntries(store, [viewKeySchema.parse(args)])
  })

  pluginService.approvals.onChanged(announce)
  pluginService.onChanged(announce)
  store.onSettingsChanged((updates) => {
    if (LIST_SETTINGS.some((key) => key in updates)) {
      announce()
    }
  })
}
