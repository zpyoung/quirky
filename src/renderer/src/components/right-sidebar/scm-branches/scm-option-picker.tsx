import { useState } from 'react'
import { ChevronsUpDown } from 'lucide-react'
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
import { translate } from '@/i18n/i18n'

export type ScmOption = { value: string; label: string; group?: string }

export function ScmOptionPicker({
  label,
  ariaLabel,
  options,
  onSelect
}: {
  label: string
  ariaLabel: string
  options: ScmOption[]
  onSelect: (value: string) => void
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const groups = new Map<string | undefined, ScmOption[]>()
  for (const option of options) {
    const group = groups.get(option.group)
    if (group) {
      group.push(option)
    } else {
      groups.set(option.group, [option])
    }
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="xs"
          aria-label={ariaLabel}
          className="min-w-0 max-w-48"
          title={label}
        >
          <span className="truncate font-mono">{label}</span>
          <ChevronsUpDown className="size-3 shrink-0" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 p-0">
        <Command>
          <CommandInput placeholder={translate('scmGraph.searchOptions', 'Search…')} />
          <CommandList>
            <CommandEmpty>{translate('scmGraph.noOptions', 'No matches.')}</CommandEmpty>
            {[...groups].map(([heading, items]) => (
              <CommandGroup key={heading ?? ''} heading={heading}>
                {items.map((option) => (
                  <CommandItem
                    key={option.value}
                    value={option.value || option.label}
                    keywords={[option.label]}
                    className="jump-palette-item font-mono"
                    onSelect={() => {
                      onSelect(option.value)
                      setOpen(false)
                    }}
                  >
                    {option.label}
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
