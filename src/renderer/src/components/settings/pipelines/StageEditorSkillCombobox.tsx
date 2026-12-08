import React, { useMemo, useState } from 'react'
import { Check, ChevronsUpDown, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'

export function SkillCombobox({
  label,
  ariaLabel,
  value,
  availableSkills,
  onChange
}: {
  label: string
  ariaLabel: string
  value: string | null
  availableSkills: readonly string[]
  onChange: (next: string | null) => void
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const options = useMemo(() => {
    const unique = new Set(availableSkills)
    if (value?.trim()) {
      unique.add(value.trim())
    }
    return [...unique].sort((a, b) => a.localeCompare(b))
  }, [availableSkills, value])
  const trimmedSearch = search.trim()
  const showCustomCreate = trimmedSearch.length > 0 && !options.includes(trimmedSearch)

  return (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="sm"
            role="combobox"
            aria-expanded={open}
            aria-label={ariaLabel}
            className="w-full justify-between"
          >
            <span className={cn('truncate text-xs font-normal', !value && 'text-muted-foreground')}>
              {value ?? translate('settings.pipelines.skill.none', 'None (prompt only)')}
            </span>
            <ChevronsUpDown className="ml-2 size-3.5 shrink-0 opacity-60" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-[280px]" align="start">
          <Command>
            <CommandInput
              placeholder={translate('settings.pipelines.skill.search', 'Search or enter skill…')}
              value={search}
              onValueChange={setSearch}
            />
            <CommandList>
              <CommandEmpty>
                {translate('settings.pipelines.skill.empty', 'No matching skills')}
              </CommandEmpty>
              <CommandGroup>
                <CommandItem
                  value="__none__"
                  onSelect={() => {
                    onChange(null)
                    setSearch('')
                    setOpen(false)
                  }}
                >
                  <Check className={cn('size-3.5', value === null ? 'opacity-100' : 'opacity-0')} />
                  <span>{translate('settings.pipelines.skill.none', 'None (prompt only)')}</span>
                </CommandItem>
                {showCustomCreate ? (
                  <CommandItem
                    value={trimmedSearch}
                    onSelect={() => {
                      onChange(trimmedSearch)
                      setSearch('')
                      setOpen(false)
                    }}
                  >
                    <Plus className="size-3.5" />
                    <span>
                      {translate('settings.pipelines.skill.useCustom', 'Use')} “{trimmedSearch}”
                    </span>
                  </CommandItem>
                ) : null}
                {options.map((skill) => (
                  <CommandItem
                    key={skill}
                    value={skill}
                    onSelect={() => {
                      onChange(skill)
                      setSearch('')
                      setOpen(false)
                    }}
                  >
                    <Check
                      className={cn('size-3.5', value === skill ? 'opacity-100' : 'opacity-0')}
                    />
                    <span className="font-mono text-xs">{skill}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
    </div>
  )
}
