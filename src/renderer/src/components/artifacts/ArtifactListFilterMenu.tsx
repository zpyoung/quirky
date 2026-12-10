import { ChevronDown, X } from 'lucide-react'
import type { RefObject } from 'react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { translate } from '@/i18n/i18n'
import {
  countArtifactFilters,
  EMPTY_ARTIFACT_FILTER,
  type ArtifactListFilter
} from './artifact-list-view'

const UPDATED_FILTERS = ['any', 'today', 'week', 'month'] as const
const EXPIRY_FILTERS = ['any', 'week', 'expired', 'never'] as const

export function ArtifactListFilterMenu({
  filter,
  typeCounts,
  onChange,
  trigger
}: {
  filter: ArtifactListFilter
  typeCounts: ReadonlyMap<string, number>
  onChange: (filter: ArtifactListFilter) => void
  trigger: RefObject<HTMLButtonElement | null>
}): React.JSX.Element {
  const count = countArtifactFilters(filter)
  const types = new Set([...typeCounts.keys(), ...filter.types])
  const updated = {
    any: translate('auto.components.artifacts.filter.anyTime', 'Any time'),
    today: translate('auto.components.artifacts.filter.today', 'Today'),
    week: translate('auto.components.artifacts.filter.pastWeek', 'Past 7 days'),
    month: translate('auto.components.artifacts.filter.pastMonth', 'Past 30 days')
  }
  const expires = {
    any: translate('auto.components.artifacts.filter.anyExpiry', 'Any expiry'),
    week: translate('auto.components.artifacts.filter.withinWeek', 'Within 7 days'),
    expired: translate('auto.components.artifacts.expired', 'Expired'),
    never: translate('auto.components.artifacts.filter.noExpiry', 'No expiry')
  }
  const typeLabel = translate('auto.components.artifacts.type', 'Type')
  const updatedLabel = translate('auto.components.artifacts.updated', 'Updated')
  const expiresLabel = translate('auto.components.artifacts.expires', 'Expires')
  const pills = [
    {
      value: filter.types.join(', '),
      label: typeLabel,
      key: 'types',
      next: { ...filter, types: [] }
    },
    {
      value: filter.updated === 'any' ? '' : updated[filter.updated],
      label: updatedLabel,
      key: 'updated',
      next: { ...filter, updated: 'any' }
    },
    {
      value: filter.expires === 'any' ? '' : expires[filter.expires],
      label: expiresLabel,
      key: 'expires',
      next: { ...filter, expires: 'any' }
    }
  ] satisfies readonly { value: string; label: string; key: string; next: ArtifactListFilter }[]
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button ref={trigger} type="button" size="xs" variant="outline">
            {translate('auto.components.artifacts.filter.title', 'Filter')}
            {count > 0 && <span className="tabular-nums">{count}</span>}
            <ChevronDown aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-44">
          <DropdownMenuSub>
            <DropdownMenuSubTrigger disabled={types.size === 0}>{typeLabel}</DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="scrollbar-sleek max-h-64 overflow-y-auto">
              {Array.from(types, (type) => (
                <DropdownMenuCheckboxItem
                  key={type}
                  checked={filter.types.includes(type)}
                  onSelect={(event) => event.preventDefault()}
                  onCheckedChange={(checked) =>
                    onChange({
                      ...filter,
                      types: checked
                        ? [...filter.types, type]
                        : filter.types.filter((item) => item !== type)
                    })
                  }
                >
                  <span className="max-w-48 truncate">{type}</span>
                  <span className="ml-auto text-muted-foreground tabular-nums">
                    {typeCounts.get(type) ?? 0}
                  </span>
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>{updatedLabel}</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuRadioGroup value={filter.updated}>
                {UPDATED_FILTERS.map((value) => (
                  <DropdownMenuRadioItem
                    key={value}
                    value={value}
                    onSelect={() => onChange({ ...filter, updated: value })}
                  >
                    {updated[value]}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>{expiresLabel}</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuRadioGroup value={filter.expires}>
                {EXPIRY_FILTERS.map((value) => (
                  <DropdownMenuRadioItem
                    key={value}
                    value={value}
                    onSelect={() => onChange({ ...filter, expires: value })}
                  >
                    {expires[value]}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          {count > 0 && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => onChange(EMPTY_ARTIFACT_FILTER)}>
                {translate('auto.components.artifacts.filter.clear', 'Clear filters')}
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {pills.map(
        ({ value, label, key, next }) =>
          value && (
            <Button
              key={key}
              type="button"
              size="xs"
              variant="secondary"
              aria-label={translate(
                'auto.components.artifacts.filter.remove',
                'Remove {{label}} filter: {{value}}',
                { label, value }
              )}
              onClick={(event) => {
                if (document.activeElement === event.currentTarget) {
                  trigger.current?.focus()
                }
                onChange(next)
              }}
              className="max-w-52 rounded-full"
            >
              <span className="min-w-0 truncate">
                {label}: {value}
              </span>
              <X aria-hidden="true" />
            </Button>
          )
      )}
    </>
  )
}
