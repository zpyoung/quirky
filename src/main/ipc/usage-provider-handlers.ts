import { ipcMain } from 'electron'
import {
  USAGE_PROVIDERS,
  USAGE_QUERY_METHODS,
  type UsageServiceEndpoint
} from '../usage/usage-service-protocol'

export function registerUsageProviderHandlers(usage: UsageServiceEndpoint): void {
  for (const provider of USAGE_PROVIDERS) {
    for (const method of USAGE_QUERY_METHODS) {
      const channel = `${provider}:${method}`
      ipcMain.handle(channel, (_event, params: unknown) => usage.call(channel, params))
    }
  }
}
