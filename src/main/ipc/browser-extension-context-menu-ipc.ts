import { ipcMain } from 'electron'
import { z } from 'zod'
import { BROWSER_EXTENSION_CONTEXT_MENU_CLICK_CHANNEL } from '../../shared/browser-guest-events'
import { invokeExtensionGuestMenu } from '../browser/extensions/browser-extension-browser-input'
import { getBrowserExtensionPageTarget } from '../browser/extensions/browser-extension-page-target'
import { isTrustedBrowserRenderer } from './browser-renderer-trust'

const click = z.strictObject({
  browserPageId: z.string().min(1).max(256),
  id: z.uuid(),
  command: z.number().int().nonnegative()
})

export function registerBrowserExtensionContextMenuHandler(): void {
  ipcMain.removeHandler(BROWSER_EXTENSION_CONTEXT_MENU_CLICK_CHANNEL)
  ipcMain.handle(BROWSER_EXTENSION_CONTEXT_MENU_CLICK_CHANNEL, (event, data: unknown): boolean => {
    const { sender, senderFrame } = event
    if (!isTrustedBrowserRenderer(sender) || !senderFrame || senderFrame !== sender.mainFrame) {
      return false
    }
    const parsed = click.safeParse(data)
    if (!parsed.success) {
      return false
    }
    const { browserPageId, id, command } = parsed.data
    const owner = getBrowserExtensionPageTarget(sender, browserPageId)
    return owner ? invokeExtensionGuestMenu(sender, owner.guest, id, command) : false
  })
}
