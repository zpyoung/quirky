'use client'

import * as React from 'react'
import { defaultFilter } from 'cmdk'
import { Check, ChevronsUpDown } from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'

export type SearchablePickerOption = {
  id: string
  label: string
  description?: string
  disabled?: boolean
  keywords?: string
}

export type SearchablePickerProps = {
  options: readonly SearchablePickerOption[]
  value: string
  onValueChange: (id: string) => void
  ariaLabel?: string
  placeholderLabel?: React.ReactNode
  searchPlaceholder?: string
  searchAriaLabel?: string
  emptyLabel?: React.ReactNode
}

/**
 * Single-choice picker with search: a Popover holding a Command list, extracted
 * from the workspace/repo comboboxes that repeated this grammar. Opening moves
 * focus to the search input; Escape closes and focus returns to the trigger.
 */
export function SearchablePicker({
  options,
  value,
  onValueChange,
  ariaLabel,
  placeholderLabel,
  searchPlaceholder,
  searchAriaLabel,
  emptyLabel
}: SearchablePickerProps): React.JSX.Element {
  const [open, setOpen] = React.useState(false)
  const inputRef = React.useRef<HTMLInputElement | null>(null)
  const focusFrameRef = React.useRef<number | null>(null)
  const selected = options.find((option) => option.id === value) ?? null

  const cancelFocusFrame = React.useCallback((): void => {
    if (focusFrameRef.current !== null) {
      cancelAnimationFrame(focusFrameRef.current)
      focusFrameRef.current = null
    }
  }, [])

  const setInputNode = React.useCallback(
    (node: HTMLInputElement | null): void => {
      if (node === null) {
        cancelFocusFrame()
      }
      inputRef.current = node
    },
    [cancelFocusFrame]
  )

  const focusSearchInput = React.useCallback((): void => {
    cancelFocusFrame()
    focusFrameRef.current = requestAnimationFrame(() => {
      focusFrameRef.current = null
      inputRef.current?.focus()
    })
  }, [cancelFocusFrame])

  const handleOpenChange = React.useCallback(
    (nextOpen: boolean): void => {
      setOpen(nextOpen)
      if (!nextOpen) {
        cancelFocusFrame()
      }
    },
    [cancelFocusFrame]
  )

  React.useEffect(() => cancelFocusFrame, [cancelFocusFrame])

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="picker-field"
          role="combobox"
          aria-expanded={open}
          aria-label={ariaLabel}
          data-slot="searchable-picker-trigger"
          className="w-full min-w-0 justify-between"
        >
          <span
            className={cn(
              'min-w-0 flex-1 truncate text-left',
              !selected && 'text-muted-foreground'
            )}
          >
            {selected?.label ?? placeholderLabel}
          </span>
          <ChevronsUpDown className="size-4 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        data-slot="searchable-picker-content"
        align="start"
        className="w-[var(--radix-popover-trigger-width)] min-w-[18rem]"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          focusSearchInput()
        }}
      >
        <Command
          label={searchAriaLabel ?? searchPlaceholder}
          filter={(_id, search, terms) => defaultFilter(terms?.[0] ?? '', search)}
        >
          <CommandInput ref={setInputNode} placeholder={searchPlaceholder} />
          <CommandList className="max-h-72">
            <CommandEmpty>{emptyLabel}</CommandEmpty>
            {options.map((option) => {
              const terms = `${option.label} ${option.keywords ?? ''} ${option.description ?? ''}`
              return (
                <CommandItem
                  // cmdk caches keywords by value. Remount a renamed row without changing its ID.
                  key={`${option.id}\0${terms}`}
                  value={option.id}
                  keywords={[terms]}
                  disabled={option.disabled}
                  onSelect={() => {
                    onValueChange(option.id)
                    setOpen(false)
                  }}
                >
                  <Check
                    className={cn('size-4', value === option.id ? 'opacity-100' : 'opacity-0')}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{option.label}</span>
                    {option.description ? (
                      <span className="block truncate text-xs text-muted-foreground">
                        {option.description}
                      </span>
                    ) : null}
                  </span>
                </CommandItem>
              )
            })}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
