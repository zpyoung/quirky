import { useState } from 'react'
import { Ellipsis } from 'lucide-react'
import type { ProviderAccountPresentationEdit } from '../../../../shared/managed-account-types'
import { translate } from '@/i18n/i18n'
import { Button } from '../ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '../ui/dropdown-menu'
import { Input } from '../ui/input'

export function AccountPresentationMenu({
  account,
  first,
  last,
  disabled,
  onEdit
}: {
  account: { id: string; email: string; displayName?: string }
  first: boolean
  last: boolean
  disabled: boolean
  onEdit: (edit: ProviderAccountPresentationEdit) => void
}): React.JSX.Element {
  const [draft, setDraft] = useState<string | null>(null)
  const nameLabel = translate('accounts.presentation.name', 'Account name')
  if (draft !== null) {
    return (
      <form
        className="flex items-center gap-1"
        onSubmit={(event) => {
          event.preventDefault()
          onEdit({ type: 'rename', accountId: account.id, displayName: draft })
          setDraft(null)
        }}
      >
        <Input
          autoFocus
          className="h-6 w-32 text-xs"
          aria-label={nameLabel}
          placeholder={account.email}
          maxLength={100}
          value={draft}
          disabled={disabled}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.stopPropagation()
              setDraft(null)
            }
          }}
        />
        <Button type="submit" size="xs" disabled={disabled}>
          {translate('settings.agents.save', 'Save')}
        </Button>
        <Button type="button" variant="ghost" size="xs" onClick={() => setDraft(null)}>
          {translate('auto.components.settings.AccountsPane.dbb9626ed1', 'Cancel')}
        </Button>
      </form>
    )
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={translate('accounts.presentation.actions', 'Actions for {{account}}', {
            account: account.displayName ?? account.email
          })}
          disabled={disabled}
        >
          <Ellipsis />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => setDraft(account.displayName ?? '')}>
          {translate('accounts.presentation.rename', 'Rename')}
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={first}
          onSelect={() => onEdit({ type: 'move', accountId: account.id, direction: 'up' })}
        >
          {translate('accounts.presentation.up', 'Move up')}
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={last}
          onSelect={() => onEdit({ type: 'move', accountId: account.id, direction: 'down' })}
        >
          {translate('accounts.presentation.down', 'Move down')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
