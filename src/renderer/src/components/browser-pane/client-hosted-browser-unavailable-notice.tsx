import { useEffect, useId, useState } from 'react'
import { Globe } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { readBrowserClientHostId } from '@/runtime/browser-client-host-identity'
import { ensureBrowserClientHostOnRuntimeContact } from '@/runtime/restored-client-hosted-browser-host-attach'
import {
  ReopenBrowserPageOnServerButton,
  reopenOnServerCaveat
} from './ReopenBrowserPageOnServerButton'
import { BROWSER_SCREENCAST_RUNTIME_CAPABILITY } from '../../../../shared/protocol-version'

/**
 * What a client-hosted page shows when its guest is not here: the page belongs to another desktop,
 * or the host that owned it is gone. There is nothing to retry locally, so the only way forward
 * offered is reopening the page on the server.
 */
export function ClientHostedBrowserUnavailableNotice({
  runtimeEnvironmentId,
  worktreeId,
  browserPageId,
  lastCommittedUrl,
  placementHostClientId
}: {
  runtimeEnvironmentId: string
  worktreeId: string
  browserPageId?: string
  lastCommittedUrl: string
  placementHostClientId: string | null
}): React.JSX.Element {
  const [detailsOpen, setDetailsOpen] = useState(false)
  const detailsId = useId()
  // Why: a runtime known to have no browser of its own (quirkyd) cannot take the page back.
  const runtimeCanHostPage = useAppStore((s) => {
    const capabilities =
      s.runtimeStatusByEnvironmentId.get(runtimeEnvironmentId)?.status?.capabilities
    return !capabilities || capabilities.includes(BROWSER_SCREENCAST_RUNTIME_CAPABILITY)
  })
  const ownHostClientId = readBrowserClientHostId()
  const onOtherDesktop = Boolean(
    placementHostClientId && ownHostClientId && placementHostClientId !== ownHostClientId
  )
  // Why on mount: a lease reconnect that fails after the control link already came back leaves
  // this desktop unhosted with no later contact edge to re-claim it.
  useEffect(() => {
    const state = useAppStore.getState()
    if (!onOtherDesktop && state.runtimeStatusByEnvironmentId.get(runtimeEnvironmentId)?.status) {
      void ensureBrowserClientHostOnRuntimeContact(state, runtimeEnvironmentId)
    }
  }, [onOtherDesktop, runtimeEnvironmentId])
  return (
    <div className="absolute inset-0 scrollbar-sleek flex overflow-y-auto p-4 text-center">
      {/* m-auto keeps a tall block scrollable from the top; relative keeps Details below without shifting the block. */}
      <div className="relative m-auto flex max-w-sm flex-col items-center">
        <Globe className="size-5 text-muted-foreground" />
        <div className="mt-3 text-balance text-sm font-semibold leading-5 text-foreground">
          {runtimeCanHostPage
            ? translate('browser.clientHosted.runsOnServerTitle', 'This tab runs on your server')
            : translate('browser.clientHosted.noBrowserTitle', 'Can’t open this tab here')}
        </div>
        {!runtimeCanHostPage ? (
          <div className="mt-1 text-xs leading-5 text-muted-foreground">
            {translate('browser.clientHosted.noBrowserBody', 'This server has no browser.')}
          </div>
        ) : null}
        {runtimeCanHostPage ? (
          <>
            <div className="mt-1 text-xs leading-5 text-muted-foreground">
              {translate('browser.clientHosted.runsOnServerBody', 'Open it there to keep going.')}
            </div>
            <ReopenBrowserPageOnServerButton
              className="mt-4"
              variant="default"
              caveatTooltip={false}
              environmentId={runtimeEnvironmentId}
              worktreeId={worktreeId}
              browserPageId={browserPageId}
              lastCommittedUrl={lastCommittedUrl}
            />
            <button
              type="button"
              className="mt-2 min-h-6 cursor-pointer rounded-sm px-2 text-xs leading-5 text-muted-foreground hover:text-foreground aria-expanded:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              aria-expanded={detailsOpen}
              aria-controls={detailsId}
              onClick={() => setDetailsOpen((open) => !open)}
            >
              {translate('browser.clientHosted.details', 'Details')}
            </button>
            <div
              id={detailsId}
              hidden={!detailsOpen}
              className="absolute inset-x-0 top-full mt-2 rounded-md border border-border bg-muted/40 px-3 py-2 text-balance text-xs leading-5 text-muted-foreground"
            >
              {reopenOnServerCaveat()}
            </div>
          </>
        ) : null}
      </div>
    </div>
  )
}
