import { useState } from 'react'
import { Check, Plus } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { issueLabelColorForName, type IssueLabel } from '../../../../shared/issues/issue-types'
import { IssueLabelChip } from './issue-display'

type IssueLabelsPickerProps = {
  selected: readonly IssueLabel[]
  catalog: readonly IssueLabel[]
  disabled: boolean
  onChange: (names: string[]) => void
}

/** Toggles labels from the project's catalog; typing a new name creates it on first use. */
export function IssueLabelsPicker({
  selected,
  catalog,
  disabled,
  onChange
}: IssueLabelsPickerProps): React.JSX.Element {
  const [query, setQuery] = useState('')
  const selectedNames = selected.map((label) => label.name)
  const trimmed = query.trim()
  const known = new Set([...catalog, ...selected].map((label) => label.name.toLowerCase()))
  const options = [
    ...catalog,
    ...selected.filter((label) => !catalog.some((c) => c.name === label.name))
  ]

  const toggle = (name: string): void => {
    const present = selectedNames.some((current) => current.toLowerCase() === name.toLowerCase())
    onChange(
      present
        ? selectedNames.filter((current) => current.toLowerCase() !== name.toLowerCase())
        : [...selectedNames, name]
    )
  }

  return (
    <div className="flex flex-wrap items-center gap-1">
      {selected.map((label) => (
        <IssueLabelChip key={label.name} name={label.name} color={label.color} />
      ))}
      <Popover>
        <PopoverTrigger asChild>
          <Button
            variant="ghost"
            size="icon-xs"
            disabled={disabled}
            aria-label={translate('issues.rail.editLabels', 'Edit labels')}
          >
            <Plus />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-56">
          <Command surface="inline" density="menu">
            <CommandInput
              value={query}
              onValueChange={setQuery}
              placeholder={translate('issues.rail.labelSearch', 'Find or create a label')}
            />
            <CommandList>
              <CommandEmpty>{translate('issues.rail.noLabels', 'No labels yet')}</CommandEmpty>
              <CommandGroup>
                {options.map((label) => (
                  <CommandItem
                    key={label.name}
                    value={label.name}
                    onSelect={() => toggle(label.name)}
                  >
                    <IssueLabelChip name={label.name} color={label.color} />
                    {selectedNames.includes(label.name) ? (
                      <Check className="ml-auto size-3.5" />
                    ) : null}
                  </CommandItem>
                ))}
                {trimmed && !known.has(trimmed.toLowerCase()) ? (
                  <CommandItem
                    value={`create:${trimmed}`}
                    onSelect={() => {
                      toggle(trimmed)
                      setQuery('')
                    }}
                  >
                    <IssueLabelChip name={trimmed} color={issueLabelColorForName(trimmed)} />
                    <span className="ml-auto text-xs text-muted-foreground">
                      {translate('issues.rail.createLabel', 'Create')}
                    </span>
                  </CommandItem>
                ) : null}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
    </div>
  )
}
