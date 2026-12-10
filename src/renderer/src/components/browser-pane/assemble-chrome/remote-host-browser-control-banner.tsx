import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { SecuritySurface } from '@/components/ui/security-surface'
import { useBrowserAgentController } from '../agent-cursor/browser-agent-activity-state'
import {
  remoteHostBrowserControlLabel,
  remoteHostBrowserControlStopLabel,
  setRemoteHostBrowserControlStopped
} from '../remote-host-browser-control'

export function RemoteHostBrowserControlBanner({
  browserPageId
}: {
  browserPageId: string
}): React.JSX.Element | null {
  const controller = useBrowserAgentController([browserPageId])
  const [stopping, setStopping] = useState(false)
  if (!controller) {
    return null
  }
  const label = remoteHostBrowserControlLabel(controller.hostLabel)
  return (
    <SecuritySurface>
      <div className="flex min-h-8 items-center gap-2 border-b border-border bg-background px-3 text-xs text-foreground">
        <span role="status" className="min-w-0 flex-1 truncate" title={label}>
          {label}
        </span>
        {window.api?.browser?.setRemoteHostStopped ? (
          <Button
            type="button"
            variant="outline"
            size="xs"
            className="shrink-0"
            disabled={stopping}
            onClick={() => {
              setStopping(true)
              void setRemoteHostBrowserControlStopped(controller, true).finally(() =>
                setStopping(false)
              )
            }}
          >
            {remoteHostBrowserControlStopLabel()}
          </Button>
        ) : null}
      </div>
    </SecuritySurface>
  )
}
