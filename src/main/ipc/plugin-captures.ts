import { ipcMain } from 'electron'
import { z } from 'zod'
import type { PluginCaptures } from '../plugins/plugin-captures'
import type { ValidDiscoveredPlugin } from '../plugins/plugin-discovery'
import type { PluginService } from '../plugins/plugin-service'
import { isTrustedBrowserRenderer } from './browser-renderer-trust'

const pluginKey = z.string().min(1).max(512)
const offerArgs = z.strictObject({ pluginKey, offer: z.unknown() })
const panelOfferArgs = offerArgs.extend({ sessionToken: z.string().min(1).max(128) })

/** What the user picks to save goes through here, so only the app's own window may call it. */
export function registerPluginCaptureHandlers(
  pluginService: PluginService,
  panelOwner: (webContentsId: number) => string
): void {
  const approved = (key: string): ValidDiscoveredPlugin | null => {
    const plugin = pluginService.findValidPlugin(key)
    return plugin && pluginService.activationState(plugin) === 'approved' ? plugin : null
  }
  const reviewer = (
    event: Electron.IpcMainInvokeEvent,
    key: string
  ): { captures: PluginCaptures; plugin: ValidDiscoveredPlugin } => {
    const { captures } = pluginService.options
    const plugin = approved(key)
    if (
      !isTrustedBrowserRenderer(event.sender) ||
      event.senderFrame !== event.sender.mainFrame ||
      !captures ||
      !plugin?.manifest.contributes.captureReview
    ) {
      throw new Error('scope_denied')
    }
    return { captures, plugin }
  }

  ipcMain.handle('plugins:offerCapture', async (event, args: unknown) => {
    await pluginService.whenReady()
    const parsed = offerArgs.parse(args)
    const { captures, plugin } = reviewer(event, parsed.pluginKey)
    return captures.offer(plugin, parsed.offer, approved)
  })
  ipcMain.handle('plugins:offerPanelCapture', async (event, args: unknown) => {
    await pluginService.whenReady()
    const parsed = panelOfferArgs.parse(args)
    const { captures, plugin } = reviewer(event, parsed.pluginKey)
    const provider = pluginService.panels.pluginOf(panelOwner(event.sender.id), parsed.sessionToken)
    if (!provider) {
      throw new Error('scope_denied')
    }
    return captures.offerRecord(plugin, provider, parsed.offer)
  })
  ipcMain.handle('plugins:discardCapture', (_event, captureId: unknown) => {
    pluginService.options.captures?.discard(z.string().parse(captureId))
  })
}
