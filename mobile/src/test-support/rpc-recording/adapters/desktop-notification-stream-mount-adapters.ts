import type { operationModuleLoader } from '../operation-module-loader'
import type { MountAdapter } from '../recording-scenario'
import { actionTable } from '../action-table'

const HOST = 'host-1'

/** Desktop notification socket and tray dismissals, on scenario-declared device state. */
export function desktopNotificationStreamMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  return {
    'notifications.desktop-stream': ({ client }) => {
      const subscribeToDesktopNotifications = modules.load<
        typeof import('../../../notifications/mobile-notifications')
      >('mobile/src/notifications/mobile-notifications.ts').subscribeToDesktopNotifications
      let stop: (() => void) | null = null
      return {
        action: actionTable('desktop notification stream action', {
          start: () => {
            stop = subscribeToDesktopNotifications(client, HOST)
            return
          },
          stop: () => {
            stop?.()
            stop = null
            return
          }
        }),
        state: () => ({ running: stop !== null }),
        dispose: () => {
          stop?.()
          stop = null
        }
      }
    }
  }
}
