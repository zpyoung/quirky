import { useState } from 'react'
import { MoreHorizontal } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import type {
  AntigravityAccountEdit,
  AntigravityAccountSummary
} from '../../../../shared/antigravity-account-types'
import { formatUsagePercentageLabel } from '../status-bar/usage-percentage-label'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '../ui/dropdown-menu'
import { Input } from '../ui/input'
import { Progress } from '../ui/progress'
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip'

export function AntigravitySavedAccountRow({
  account,
  active,
  selected,
  busy,
  canEdit,
  canMoveUp,
  canMoveDown,
  onEdit,
  onSelect,
  onRemove
}: {
  account: AntigravityAccountSummary
  active: boolean
  selected: boolean
  busy: boolean
  canEdit: boolean
  canMoveUp: boolean
  canMoveDown: boolean
  onEdit: (edit: AntigravityAccountEdit) => void
  onSelect: () => void
  onRemove: () => void
}): React.JSX.Element {
  const [draft, setDraft] = useState<string | null>(null)
  const name =
    account.displayName ??
    account.email ??
    translate('accounts.antigravity.saved', 'Saved Google account')
  const nameLabel = translate('accounts.antigravity.displayName', 'Account name')
  const actionsLabel = translate(
    'accounts.antigravity.accountActions',
    'Account actions for {{name}}',
    { name }
  )

  return (
    <div className="space-y-2 rounded-md border p-3" data-current={active ? 'true' : undefined}>
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <p className="truncate text-xs font-medium" title={name}>
            {name}
          </p>
          {account.displayName && account.email && (
            <p className="truncate text-xs text-muted-foreground" title={account.email}>
              {account.email}
            </p>
          )}
          {active && (
            <Badge variant="secondary">
              {translate('accounts.antigravity.nativeActive', 'Native account')}
            </Badge>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button size="xs" variant="outline" disabled={busy} onClick={onSelect}>
            {selected && active
              ? translate('accounts.antigravity.selected', 'Selected')
              : translate('accounts.antigravity.select', 'Select')}
          </Button>
          {canEdit ? (
            <DropdownMenu>
              <Tooltip>
                <TooltipTrigger asChild>
                  <DropdownMenuTrigger asChild>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      disabled={busy}
                      aria-label={actionsLabel}
                    >
                      <MoreHorizontal />
                    </Button>
                  </DropdownMenuTrigger>
                </TooltipTrigger>
                <TooltipContent>{actionsLabel}</TooltipContent>
              </Tooltip>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => setDraft(account.displayName ?? '')}>
                  {translate('accounts.antigravity.rename', 'Rename')}
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={!canMoveUp}
                  onSelect={() => onEdit({ kind: 'move', direction: 'up' })}
                >
                  {translate('accounts.antigravity.moveUp', 'Move up')}
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={!canMoveDown}
                  onSelect={() => onEdit({ kind: 'move', direction: 'down' })}
                >
                  {translate('accounts.antigravity.moveDown', 'Move down')}
                </DropdownMenuItem>
                <DropdownMenuItem variant="destructive" disabled={active} onSelect={onRemove}>
                  {translate('accounts.antigravity.remove', 'Remove')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            <Button
              size="xs"
              variant="ghost"
              disabled={busy || active || selected}
              onClick={onRemove}
            >
              {translate('accounts.antigravity.remove', 'Remove')}
            </Button>
          )}
        </div>
      </div>
      {canEdit && draft !== null && (
        <form
          className="flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            if (!busy) {
              onEdit({ kind: 'rename', displayName: draft.trim() })
              setDraft(null)
            }
          }}
        >
          <Input
            aria-label={nameLabel}
            placeholder={account.email ?? nameLabel}
            maxLength={80}
            value={draft}
            disabled={busy}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.stopPropagation()
                setDraft(null)
              }
            }}
            className="h-8"
          />
          <Button type="submit" size="sm" disabled={busy}>
            {translate('accounts.antigravity.saveName', 'Save name')}
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setDraft(null)}>
            {translate('accounts.antigravity.cancelRename', 'Cancel')}
          </Button>
        </form>
      )}
      {account.usage && (
        <div className="space-y-2 text-xs text-muted-foreground">
          <p>
            {translate('accounts.antigravity.lastRead', 'Last read {{time}}', {
              time: new Date(account.usage.updatedAt).toLocaleString()
            })}
          </p>
          {account.usage.buckets.map((bucket, index) => (
            <div key={`${bucket.name}:${index}`} className="space-y-1">
              <div className="flex justify-between gap-2">
                <span>{bucket.name}</span>
                <span className="shrink-0 tabular-nums">
                  {formatUsagePercentageLabel(bucket.usedPercent, 'used')}
                </span>
              </div>
              <Progress value={bucket.usedPercent} aria-label={bucket.name} className="h-1" />
              {bucket.resetsAt !== null && (
                <p>
                  {translate('accounts.antigravity.resetsAt', 'Resets {{time}}', {
                    time: new Date(bucket.resetsAt).toLocaleString()
                  })}
                </p>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
