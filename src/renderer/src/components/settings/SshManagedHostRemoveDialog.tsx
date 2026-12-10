import type { SshTarget } from '../../../../shared/ssh-types'
import { getManagedQuirkydClaimEnvironmentIds } from '../../../../shared/managed-quirkyd-ssh-owner'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import { Button } from '../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../ui/dialog'

/** Main refuses to remove a host its managed server still holds; only Stop or Forget frees it. */
export function isManagedServerSshHost(
  target: Pick<SshTarget, 'quirkydFence' | 'quirkydProvisioning'>
): boolean {
  return target.quirkydFence !== undefined || target.quirkydProvisioning !== undefined
}

/**
 * A claim naming no loaded server is abandoned setup with nothing to Stop or Forget; main decides.
 * First setup never claims a host with direct workspaces, so those mean a conversion still needs them.
 */
export function refusesManagedSshHostRemoval(
  target: Pick<SshTarget, 'quirkydFence' | 'quirkydProvisioning'>,
  hasDirectWorkspaces: boolean
): boolean {
  const { runtimeEnvironmentCatalogHydrated, runtimeEnvironments } = useAppStore.getState()
  return (
    isManagedServerSshHost(target) &&
    (hasDirectWorkspaces ||
      !runtimeEnvironmentCatalogHydrated ||
      getManagedQuirkydClaimEnvironmentIds(target).some((id) =>
        runtimeEnvironments.some((environment) => environment.id === id)
      ))
  )
}

/** Sends a host Quirky runs on to its server row instead of a removal main would refuse. */
export function SshManagedHostRemoveDialog({
  label,
  onClose
}: {
  label: string | null
  onClose: () => void
}): React.JSX.Element {
  const openManagedServers = (): void => {
    useAppStore
      .getState()
      .openSettingsTarget({ pane: 'servers', repoId: null, sectionId: 'managed-servers' })
    onClose()
  }
  return (
    <Dialog open={label !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-sm sm:max-w-sm" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>
            {translate(
              'auto.components.settings.SshTargetDestructiveActions.4808966c41',
              'Remove SSH Target'
            )}
          </DialogTitle>
          <DialogDescription>
            {translate(
              'auto.components.settings.sshManagedHostRemove.descriptionServerHost',
              'Quirky runs on {{label}}. In Remote Quirky Servers, open the ⋯ menu on {{label}} and choose Stop… to remove Quirky from the host, or Forget… if the host is gone. Then you can remove this SSH host.',
              { label: label ?? '' }
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {translate('auto.components.settings.SshDestructiveActionDialog.895b216267', 'Cancel')}
          </Button>
          <Button onClick={openManagedServers}>
            {translate(
              'auto.components.settings.sshManagedHostRemove.openServers',
              'Open Remote Quirky Servers'
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
