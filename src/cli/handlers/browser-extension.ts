import type {
  BrowserExtensionListResult,
  BrowserExtensionReloadResult
} from '../../shared/browser-extensions'
import type { CommandHandler } from '../dispatch'
import { getOptionalStringFlag, getRequiredStringFlag } from '../flags'
import { printResult } from '../format'

export const BROWSER_EXTENSION_HANDLERS: Record<string, CommandHandler> = {
  'extension list': async ({ flags, client, json }) => {
    const profileId = getOptionalStringFlag(flags, 'profile')
    const result = await client.call<BrowserExtensionListResult>(
      'browser.extensionList',
      profileId ? { profileId } : {}
    )
    printResult(result, json, ({ extensions, profileId: selected }) =>
      extensions.length === 0
        ? `No browser extensions installed in profile ${selected}.`
        : extensions
            .map(
              ({ id, name, version, enabled, loadFailed }) =>
                `${id}\t${name}\t${version}\t${loadFailed ? 'failed' : enabled ? 'enabled' : 'disabled'}`
            )
            .join('\n')
    )
  },
  'extension reload': async ({ flags, client, json }) => {
    const extensionId = getRequiredStringFlag(flags, 'extension-id')
    const profileId = getOptionalStringFlag(flags, 'profile')
    const result = await client.call<BrowserExtensionReloadResult>('browser.extensionReload', {
      extensionId,
      ...(profileId ? { profileId } : {})
    })
    printResult(
      result,
      json,
      ({ reloaded, failed }) => `Extension ${extensionId}: ${reloaded} reloaded, ${failed} failed.`
    )
  }
}
