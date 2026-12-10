import { Laptop, Server } from 'lucide-react'
import { toast } from 'sonner'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { findPage } from '@/store/slices/browser-page-records'
import { runtimeHostsPagesOnThisDesktop } from '@/lib/client-creation-action-policy'
import { selectExecutionHostDisplayLabel } from '@/lib/execution-host-display-label'
import { resolveBrowserSourceUnifiedTab } from '@/lib/browser-workspace-source-resolution'
import { BROWSER_SCREENCAST_RUNTIME_CAPABILITY } from '../../../../shared/browser-runtime-capabilities'
import { normalizeExternalBrowserUrl } from '../../../../shared/browser-url'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host'
import {
  moveBrowserPageAcrossDevices,
  type BrowserPageDeviceMoveTarget
} from './browser-page-device-move'

export function BrowserPageDeviceMoveItem({ target }: { target: BrowserPageDeviceMoveTarget }) {
  const { browserPageId, environmentId, worktreeId, destination } = target
  const available = useAppStore((state) => {
    const handle = state.remoteBrowserPageHandlesByPageId[browserPageId]
    if (!handle || handle.staged || handle.environmentId !== environmentId) {
      return false
    }
    const source = resolveBrowserSourceUnifiedTab(state, browserPageId, worktreeId)
    const page = findPage(state.browserPagesByWorkspace, browserPageId)
    if (source?.isPinned || !page || !normalizeExternalBrowserUrl(page.url)) {
      return false
    }
    return destination === 'client'
      ? handle.placement?.kind !== 'client' &&
          runtimeHostsPagesOnThisDesktop(state, environmentId, 'client')
      : handle.placement?.kind === 'client' &&
          state.runtimeStatusByEnvironmentId
            .get(environmentId)
            ?.status?.capabilities?.includes(BROWSER_SCREENCAST_RUNTIME_CAPABILITY) === true
  })
  const hostLabel = useAppStore((state) =>
    selectExecutionHostDisplayLabel(state, toRuntimeExecutionHostId(environmentId))
  )
  if (!available) {
    return null
  }
  const Icon = destination === 'client' ? Laptop : Server
  const reportFailure = () =>
    toast.error(
      translate('browser.deviceMove.failed', 'Could not open the page on the other device.')
    )
  return (
    <DropdownMenuItem
      title={translate(
        'browser.deviceMove.tooltip',
        'Opens this address on the other device. You may need to sign in again.'
      )}
      onSelect={() => {
        void moveBrowserPageAcrossDevices(target).then((outcome) => {
          if (outcome === 'failed') {
            reportFailure()
          } else if (outcome === 'kept-source') {
            toast.info(
              translate(
                'browser.deviceMove.keptSource',
                'Opened the page there and kept the original tab.'
              )
            )
          }
        }, reportFailure)
      }}
    >
      <Icon className="mr-2 size-3.5" />
      {destination === 'client'
        ? translate('browser.deviceMove.toDesktop', 'Open on this computer')
        : translate('browser.deviceMove.toServer', 'Open on {{host}}', { host: hostLabel })}
    </DropdownMenuItem>
  )
}
