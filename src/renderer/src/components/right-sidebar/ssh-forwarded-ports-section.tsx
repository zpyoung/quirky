import React, { useState } from 'react'
import { ChevronRight, Plus } from 'lucide-react'
import { useAppStore } from '@/store'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import type { PortForwardEntry, UnrestoredPortForward } from '../../../../shared/ssh-types'
import { translate } from '@/i18n/i18n'
import { SshForwardedPortRow } from './ssh-forwarded-port-row'
import { SshUnrestoredPortRow } from './ssh-unrestored-port-row'
import type { PortForwardDialogState } from './ssh-port-forward-dialog'
import { browserUrlForPortForwardEntry } from '@/lib/workspace-port-urls'
import { openForwardedUrlInSystemBrowser } from '@/lib/forwarded-url-system-browser-open'
import { portForwardOwnerKey, type PortForwardOwner } from './port-forward-owner'

const NO_FORWARDS: readonly PortForwardEntry[] = []
const NO_UNRESTORED: readonly UnrestoredPortForward[] = []

/** This client's forwards of a host whose ports another endpoint scans: through an SSH host, or a paired server's own connection. */
export function SshForwardedPortsSection({
  owner,
  canAdd,
  onOpenDialog
}: {
  owner: PortForwardOwner
  /** The owner's connection can start a forward now. */
  canAdd: boolean
  onOpenDialog: (state: PortForwardDialogState) => void
}): React.JSX.Element {
  const forwards = useAppStore(
    (s) => s.portForwardsByConnection[portForwardOwnerKey(owner)] ?? NO_FORWARDS
  )
  const unrestored = useAppStore(
    (s) => s.unrestoredPortForwardsByConnection[portForwardOwnerKey(owner)] ?? NO_UNRESTORED
  )
  const count = forwards.length + unrestored.length
  const [collapsed, setCollapsed] = useState(false)

  return (
    <div className="px-3 pt-2" data-ssh-forwarded-ports="">
      <div className="mb-1 flex items-center gap-1">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-1 text-left"
          onClick={() => setCollapsed((value) => !value)}
          aria-expanded={!collapsed}
        >
          <ChevronRight
            size={12}
            className={cn('text-muted-foreground transition-transform', !collapsed && 'rotate-90')}
          />
          <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
            {translate('auto.components.right.sidebar.PortsPanel.ddbe58d74e', 'Forwarded')}
          </span>
          {count > 0 && <span className="ml-1 text-[10px] text-muted-foreground/60">{count}</span>}
        </button>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={!canAdd}
          onClick={() => onOpenDialog({ mode: 'add', owner, defaults: {} })}
        >
          <Plus />
          {translate('auto.components.right.sidebar.PortsPanel.a103dae837', 'Add')}
        </Button>
      </div>
      {!collapsed &&
        (count > 0 ? (
          <>
            {forwards.map((entry) => (
              <SshForwardedPortRow
                key={entry.id}
                owner={owner}
                entry={entry}
                onEdit={() => onOpenDialog({ mode: 'edit', owner, entry })}
                // Why the system browser: the forward listens on this machine, while the workspace's
                // Quirky browser may be the server's or routed through the SSH host.
                onOpenInBrowser={() =>
                  void openForwardedUrlInSystemBrowser(
                    browserUrlForPortForwardEntry(entry),
                    entry,
                    owner.kind === 'ssh' ? 'ssh' : 'paired'
                  )
                }
              />
            ))}
            {unrestored.map((forward) => (
              <SshUnrestoredPortRow
                key={`${forward.localPort}:${forward.remoteHost}:${forward.remotePort}`}
                targetId={portForwardOwnerKey(owner)}
                forward={forward}
              />
            ))}
          </>
        ) : (
          <p className="py-1 text-xs text-muted-foreground">
            {translate(
              'auto.components.right.sidebar.PortsPanel.04efd3dad4',
              'Forward a port to access remote services on your local machine.'
            )}
          </p>
        ))}
    </div>
  )
}
