import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import type { DesktopBrowserBridgeController } from '../../../../shared/desktop-browser-bridge-host-control-contract'
import { Button } from '@/components/ui/button'
import { SecuritySurface } from '@/components/ui/security-surface'
import { translate } from '@/i18n/i18n'
import {
  REMOTE_HOST_BROWSER_CONTROL_CHANGED_EVENT,
  setRemoteHostBrowserControlStopped
} from '../browser-pane/remote-host-browser-control'

export function BrowserStoppedRemoteHostsSetting(): React.JSX.Element | null {
  const [hosts, setHosts] = useState<DesktopBrowserBridgeController[]>([])
  const [pending, setPending] = useState(false)
  const listHosts = window.api?.browser?.listStoppedRemoteHosts
  const setStopped = window.api?.browser?.setRemoteHostStopped

  useEffect(() => {
    if (!listHosts) {
      return
    }
    let sequence = 0
    const refresh = (): void => {
      const request = ++sequence
      void listHosts().then(
        (next) => {
          if (sequence === request) {
            setHosts(next)
          }
        },
        () => {
          if (sequence === request) {
            toast.error(
              translate('remoteHostBrowserControl.loadFailed', 'Couldn’t load stopped SSH hosts.')
            )
          }
        }
      )
    }
    refresh()
    window.addEventListener(REMOTE_HOST_BROWSER_CONTROL_CHANGED_EVENT, refresh)
    return () => {
      sequence += 1
      window.removeEventListener(REMOTE_HOST_BROWSER_CONTROL_CHANGED_EVENT, refresh)
    }
  }, [listHosts])

  if (!setStopped || hosts.length === 0) {
    return null
  }

  return (
    <SecuritySurface>
      <div className="mt-3 space-y-1.5 rounded-md border border-border bg-background p-3 text-xs text-foreground">
        <p className="font-medium">
          {translate(
            'remoteHostBrowserControl.stoppedHosts',
            'SSH hosts with browser control stopped'
          )}
        </p>
        {hosts.map(({ targetId, hostLabel }) => (
          <div key={targetId} className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate" title={hostLabel}>
              {hostLabel}
            </span>
            <Button
              type="button"
              variant="outline"
              size="xs"
              className="shrink-0"
              disabled={pending}
              onClick={() => {
                setPending(true)
                void setRemoteHostBrowserControlStopped({ targetId, hostLabel }, false).finally(
                  () => setPending(false)
                )
              }}
            >
              {translate('remoteHostBrowserControl.reenable', 'Re-enable browser control')}
            </Button>
          </div>
        ))}
      </div>
    </SecuritySurface>
  )
}
