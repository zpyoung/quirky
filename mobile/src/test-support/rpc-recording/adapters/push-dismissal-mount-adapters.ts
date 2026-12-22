import type { operationModuleLoader } from '../operation-module-loader'
import type { MountAdapter } from '../recording-scenario'
import { actionTable } from '../action-table'

const HOST = 'host-1'

/** Tray reconciliation; the scenario declares everything read off the device. */
export function pushDismissalMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  return {
    'notifications.push-dismissal': ({ client }) => {
      const requestNotificationCatchup = modules.load<
        typeof import('../../../notifications/push-dismissal-reconciliation')
      >('mobile/src/notifications/push-dismissal-reconciliation.ts').requestNotificationCatchup
      let disposed = false
      return {
        action: actionTable('push dismissal action', {
          catchup: () => requestNotificationCatchup(client, HOST, () => disposed),
          unmount: () => {
            disposed = true
            return
          }
        }),
        state: () => ({ disposed }),
        dispose: () => {
          disposed = true
        }
      }
    }
  }
}
