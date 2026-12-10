import { InvalidArgumentError, type RpcContext } from './core'
import { isHostOwnPhone } from './host-own-phone'

export function assertMobileMaintenanceAllowed(context: RpcContext): void {
  if (context.clientKind !== 'mobile') {
    return
  }
  if (
    !context.pairedDeviceId ||
    !isHostOwnPhone(context) ||
    context.runtime.requireStore().getSettings().allowPairedPhoneUpdates !== true
  ) {
    throw new InvalidArgumentError(
      'Enable updates from paired phones in Quirky Settings → Mobile on this computer.'
    )
  }
}
