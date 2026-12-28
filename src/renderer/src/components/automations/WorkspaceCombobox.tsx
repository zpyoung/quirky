import React from 'react'

import { SearchablePicker } from '@/components/ui/searchable-picker'
import type { Worktree } from '../../../../shared/worktree/types'
import { translate } from '@/i18n/i18n'

export function WorkspaceCombobox({
  worktrees,
  value,
  triggerClassName,
  onValueChange
}: {
  worktrees: Worktree[]
  value: string
  triggerClassName?: string
  onValueChange: (workspaceId: string) => void
}): React.JSX.Element {
  return (
    <SearchablePicker
      options={worktrees.map((worktree) => ({
        id: worktree.id,
        label: worktree.displayName
      }))}
      value={value}
      onValueChange={onValueChange}
      triggerClassName={triggerClassName}
      placeholderLabel={translate(
        'auto.components.automations.WorkspaceCombobox.66a0cd9628',
        'Select workspace'
      )}
      searchPlaceholder={translate(
        'auto.components.automations.WorkspaceCombobox.8e9c8cc6b5',
        'Search workspaces...'
      )}
      emptyLabel={translate(
        'auto.components.automations.WorkspaceCombobox.ee5b280eba',
        'No workspaces found.'
      )}
    />
  )
}
