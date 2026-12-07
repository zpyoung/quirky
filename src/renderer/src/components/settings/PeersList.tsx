import { Pencil, Trash2, Users } from 'lucide-react'
import {
  peerColorForKey,
  peerNameCollidesWithHarness,
  savedPeerKey,
  type SavedPeer
} from '../../../../shared/consult/consult-saved-peer'
import { isTuiAgent } from '../../../../shared/tui-agent-config'
import { AgentIcon } from '@/lib/agent-catalog'
import { structuredAgentLabel } from '@/lib/structured-agent-session-launch-label'
import { cn } from '@/lib/utils'
import { translate } from '@/i18n/i18n'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { PEER_SWATCH_CLASS } from '../chat/consult/peer-color-classes'

function PeerRow({
  peer,
  installed,
  onEdit,
  onRemove
}: {
  peer: SavedPeer
  installed: boolean
  onEdit: (peer: SavedPeer) => void
  onRemove: (peer: SavedPeer) => void
}): React.JSX.Element {
  const color = peer.color ?? peerColorForKey(savedPeerKey(peer.id))
  const collides = peerNameCollidesWithHarness(peer.name)
  return (
    <div className="group/peer flex items-center gap-3 rounded-md px-2 py-2.5 transition-colors hover:bg-accent/60 focus-within:bg-accent/60">
      <span
        aria-hidden
        className={cn('size-2.5 shrink-0 rounded-full', PEER_SWATCH_CLASS[color])}
      />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-sm font-medium">{peer.name}</span>
          {installed ? null : (
            <Badge variant="outline">
              {translate('components.settings.peers.notInstalled', 'Not installed on this host')}
            </Badge>
          )}
        </div>
        <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          <AgentIcon agent={isTuiAgent(peer.agent) ? peer.agent : null} size={12} />
          <span className="truncate">
            {structuredAgentLabel(peer.agent)} · {peer.model}
            {peer.effort ? ` · ${peer.effort}` : ''}
          </span>
        </div>
        {collides ? (
          <p className="mt-1 text-xs text-status-warning">
            {translate(
              'components.settings.peers.renameNotice',
              'This name is also a harness name. Rename this peer so @@{{name}} is unambiguous.',
              { name: peer.name }
            )}
          </p>
        ) : null}
      </div>
      {/* Why can-hover: touch devices never hover, so the actions must stay visible there. */}
      <div className="flex shrink-0 items-center gap-0.5 transition-opacity can-hover:opacity-0 group-hover/peer:opacity-100 group-focus-within/peer:opacity-100">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={translate('components.settings.peers.edit', 'Edit {{name}}', {
            name: peer.name
          })}
          onClick={() => onEdit(peer)}
        >
          <Pencil />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={translate('components.settings.peers.remove', 'Delete {{name}}', {
            name: peer.name
          })}
          onClick={() => onRemove(peer)}
        >
          <Trash2 />
        </Button>
      </div>
    </div>
  )
}

/** The saved peers, or the empty state with the Add peer action when there are none. */
export function PeersList({
  peers,
  isInstalled,
  onAdd,
  onEdit,
  onRemove
}: {
  peers: readonly SavedPeer[]
  isInstalled: (agent: string) => boolean
  onAdd: () => void
  onEdit: (peer: SavedPeer) => void
  onRemove: (peer: SavedPeer) => void
}): React.JSX.Element {
  if (peers.length === 0) {
    return (
      <div className="flex flex-col items-center gap-3 px-2 py-10 text-center">
        <Users className="size-7 text-muted-foreground/50" />
        <div className="space-y-1">
          <p className="text-sm text-muted-foreground">
            {translate('components.settings.peers.emptyTitle', 'No saved peers yet')}
          </p>
          <p className="text-xs text-muted-foreground/80">
            {translate(
              'components.settings.peers.emptyBody',
              'Save a harness and model under a name, then ask for it in a chat with @@name.'
            )}
          </p>
        </div>
        <Button type="button" size="sm" onClick={onAdd}>
          {translate('components.settings.peers.add', 'Add peer')}
        </Button>
      </div>
    )
  }
  return (
    <div className="-mx-2 divide-y divide-border/50">
      {peers.map((peer) => (
        <PeerRow
          key={peer.id}
          peer={peer}
          installed={isInstalled(peer.agent)}
          onEdit={onEdit}
          onRemove={onRemove}
        />
      ))}
    </div>
  )
}
