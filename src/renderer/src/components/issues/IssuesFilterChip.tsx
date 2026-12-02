import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'

export type IssuesFilterOption<TValue extends string> = { value: TValue; label: string }

/** A toolbar chip that opens a multi-select menu and shows how many values are on. */
export function IssuesFilterChip<TValue extends string>({
  label,
  options,
  selected,
  onChange
}: {
  label: string
  options: readonly IssuesFilterOption<TValue>[]
  selected: readonly TValue[]
  onChange: (next: TValue[]) => void
}): React.JSX.Element {
  const active = selected.length > 0
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant={active ? 'secondary' : 'outline'} size="xs">
          {label}
          {active ? <span className="text-muted-foreground">{selected.length}</span> : null}
          <ChevronDown />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <div className="max-h-72 overflow-y-auto scrollbar-sleek">
          {options.map((option) => (
            <DropdownMenuCheckboxItem
              key={option.value}
              checked={selected.includes(option.value)}
              onSelect={(event) => event.preventDefault()}
              onCheckedChange={(checked) =>
                onChange(
                  checked
                    ? [...selected, option.value]
                    : selected.filter((value) => value !== option.value)
                )
              }
            >
              {option.label}
            </DropdownMenuCheckboxItem>
          ))}
          {options.length === 0 ? (
            <p className="px-2 py-1.5 text-xs text-muted-foreground">—</p>
          ) : null}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
