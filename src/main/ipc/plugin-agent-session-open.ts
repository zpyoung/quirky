import { ipcMain } from 'electron'
import { z } from 'zod'
import { agentSessionOpenParams } from '../../shared/plugins/project-activity'
import type { PluginService } from '../plugins/plugin-service'
import { isTrustedBrowserRenderer } from './browser-renderer-trust'

const argsSchema = agentSessionOpenParams.extend({
  pluginKey: z.string().min(1).max(512),
  sessionToken: z.string().min(1).max(128)
})

/** What a mounted panel asks to open goes through here, so only the app's own window may call it. */
export function registerPluginAgentSessionOpenHandler(
  pluginService: PluginService,
  panelOwner: (webContentsId: number) => string
): void {
  ipcMain.handle('plugins:openPanelAgentSession', async (event, args: unknown) => {
    await pluginService.whenReady()
    const parsed = argsSchema.parse(args)
    if (!isTrustedBrowserRenderer(event.sender) || event.senderFrame !== event.sender.mainFrame) {
      return false
    }
    const plugin = pluginService.findValidPlugin(parsed.pluginKey)
    if (!plugin || pluginService.activationState(plugin) !== 'approved') {
      return false
    }
    const provider = pluginService.panels.pluginOf(panelOwner(event.sender.id), parsed.sessionToken)
    if (provider?.pluginKey !== plugin.pluginKey) {
      return false
    }
    const activity = pluginService.options.projectActivity
    if (!activity) {
      return false
    }
    try {
      return await activity.openAgentSessionForPanel(plugin, {
        projectKey: parsed.projectKey,
        sessionId: parsed.sessionId
      })
    } catch {
      return false
    }
  })
}
