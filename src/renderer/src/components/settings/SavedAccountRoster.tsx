import { useState } from 'react'
import { translate } from '@/i18n/i18n'
import { Input } from '../ui/input'

type SearchableAccount = {
  id: string
  email: string
  displayName?: string
  organizationName?: string | null
  workspaceLabel?: string | null
}

export function SavedAccountRoster<T extends SearchableAccount>({
  accounts,
  renderRow
}: {
  accounts: readonly T[]
  renderRow: (account: T, index: number, filtering: boolean) => React.JSX.Element
}): React.JSX.Element {
  const [query, setQuery] = useState('')
  const search = query.trim().toLowerCase()
  const rows: React.JSX.Element[] = []
  accounts.forEach((account, index) => {
    if (
      search &&
      ![account.displayName, account.email, account.organizationName, account.workspaceLabel].some(
        (value) => value?.toLowerCase().includes(search)
      )
    ) {
      return
    }
    rows.push(renderRow(account, index, search !== ''))
  })
  const label = translate('accounts.presentation.search', 'Search saved accounts')
  return (
    <div className="space-y-2">
      {accounts.length > 1 || query ? (
        <Input
          aria-label={label}
          placeholder={label}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      ) : null}
      {rows.length ? (
        <div className="max-h-80 space-y-2 overflow-y-auto scrollbar-sleek">{rows}</div>
      ) : (
        <p className="px-3 py-2 text-xs text-muted-foreground">
          {translate('accounts.presentation.noMatches', 'No accounts match your search.')}
        </p>
      )}
    </div>
  )
}
