import { translate } from '@/i18n/i18n'
import { useMemo, useState } from 'react'
import { Check, Search } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { providerLabel, type RouteModel } from './picker-route'

const ROW_CLASS =
  'flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-sm hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50'

/** Provider filter row: contents-sized pill on narrow layouts, full column width when wide. */
const PROVIDER_ROW_CLASS =
  'flex shrink-0 items-center gap-2 rounded-md px-2 py-1 text-left text-sm hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50 @sm:w-full'

/** Moves focus between the model rows of this list only (the provider filter is excluded). */
function moveModelFocus(event: React.KeyboardEvent<HTMLElement>): void {
  const step =
    event.key === 'ArrowDown' || event.key === 'End'
      ? 1
      : event.key === 'ArrowUp' || event.key === 'Home'
        ? -1
        : 0
  if (step === 0) {
    return
  }
  const radios = Array.from(
    event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]:not(:disabled)')
  )
  if (radios.length === 0) {
    return
  }
  const at = event.target instanceof HTMLElement ? radios.indexOf(event.target) : -1
  if (at === -1) {
    return
  }
  event.preventDefault()
  const next =
    event.key === 'End'
      ? radios.length - 1
      : event.key === 'Home'
        ? 0
        : (at + step + radios.length) % radios.length
  radios[next]?.focus()
}

/** A model decorated once with its derived provider and search haystack. */
type RouteEntry = { model: RouteModel; provider: string | undefined; haystack: string }

/** Same-named models stay together; provider breaks the tie, then the exact ID. */
function compareEntries(a: RouteEntry, b: RouteEntry): number {
  return (
    a.model.label.localeCompare(b.model.label) ||
    (a.provider ?? '').localeCompare(b.provider ?? '') ||
    a.model.id.localeCompare(b.model.id)
  )
}

export function RouteColumns({
  models,
  selected,
  onSelect,
  disabled
}: {
  models: readonly RouteModel[]
  selected: string | undefined
  onSelect: (id: string) => void
  disabled: boolean
}): React.JSX.Element {
  const [query, setQuery] = useState('')
  const [providerFilter, setProviderFilter] = useState<string | null>(null)

  // Provider and haystack are derived and the list sorted once per catalog;
  // a query change below only filters, never re-sorts.
  const entries = useMemo<RouteEntry[]>(
    () =>
      models
        .map((model) => {
          const provider = providerLabel(model.id, model.description)
          return {
            model,
            provider,
            haystack: `${model.label} ${model.id} ${provider ?? ''}`.toLowerCase()
          }
        })
        .sort(compareEntries),
    [models]
  )

  const providers = useMemo(() => {
    const seen = new Set<string>()
    for (const entry of entries) {
      if (entry.provider !== undefined) {
        seen.add(entry.provider)
      }
    }
    return [...seen].sort((a, b) => a.localeCompare(b))
  }, [entries])

  // A filter whose provider left the catalog reads as "all providers".
  const activeProvider =
    providerFilter !== null && providers.includes(providerFilter) ? providerFilter : null

  const visible = useMemo(() => {
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
    return entries.filter(
      (entry) =>
        (activeProvider === null || entry.provider === activeProvider) &&
        terms.every((term) => entry.haystack.includes(term))
    )
  }, [entries, query, activeProvider])

  const tabbableId = useMemo(() => {
    const enabled = visible.filter((entry) => !entry.model.disabled)
    return enabled.find((entry) => entry.model.id === selected)?.model.id ?? enabled[0]?.model.id
  }, [visible, selected])

  return (
    <div data-option="model" className="@container flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="relative">
        <Search
          className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground"
          aria-hidden
        />
        <Input
          type="search"
          value={query}
          disabled={disabled}
          onChange={(event) => setQuery(event.target.value)}
          aria-label={translate('components.chat.composer.routeSearch', 'Search models')}
          placeholder={translate(
            'components.chat.composer.routeSearchPlaceholder',
            'Search by model, provider or ID…'
          )}
          className="h-8 pl-7 text-sm"
        />
      </div>
      <div className="mt-1 flex min-h-0 flex-1 flex-col @sm:flex-row">
        {providers.length > 0 ? (
          <div className="min-w-0 shrink-0 border-b border-border @sm:w-36 @sm:border-r @sm:border-b-0">
            <p className="px-2 pt-1.5 pb-0.5 text-xs font-medium text-muted-foreground">
              {translate('components.chat.composer.routeProvider', 'Provider')}
            </p>
            <div
              role="group"
              aria-label={translate('components.chat.composer.routeProvider', 'Provider')}
              className="scrollbar-sleek flex max-h-64 flex-row gap-0.5 overflow-x-auto p-1 @sm:flex-col @sm:overflow-x-hidden @sm:overflow-y-auto"
            >
              <button
                type="button"
                aria-pressed={activeProvider === null}
                data-current={activeProvider === null || undefined}
                disabled={disabled}
                className={cn(
                  PROVIDER_ROW_CLASS,
                  activeProvider === null && 'bg-accent text-accent-foreground'
                )}
                onClick={() => setProviderFilter(null)}
              >
                <span className="truncate">
                  {translate('components.chat.composer.routeAllProviders', 'All providers')}
                </span>
              </button>
              {providers.map((provider) => (
                <button
                  key={provider}
                  type="button"
                  aria-pressed={activeProvider === provider}
                  data-current={activeProvider === provider || undefined}
                  disabled={disabled}
                  className={cn(
                    PROVIDER_ROW_CLASS,
                    activeProvider === provider && 'bg-accent text-accent-foreground'
                  )}
                  onClick={() => setProviderFilter(provider)}
                >
                  <span className="truncate">{provider}</span>
                </button>
              ))}
            </div>
          </div>
        ) : null}
        <div
          role="radiogroup"
          aria-label={translate('components.chat.composer.routeModel', 'Model')}
          onKeyDown={moveModelFocus}
          className="scrollbar-sleek max-h-64 min-h-48 min-w-0 flex-1 overflow-y-auto p-1 @sm:min-h-0"
        >
          {visible.length === 0 ? (
            <p className="px-2 py-3 text-xs text-muted-foreground">
              {models.length === 0
                ? translate('components.chat.composer.routeNoModels', 'No models available.')
                : translate(
                    'components.chat.composer.routeNoMatch',
                    'No models match. Try a different search or provider.'
                  )}
            </p>
          ) : (
            visible.map(({ model, provider }) => (
              <Tooltip key={model.id}>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={model.id === selected}
                    aria-label={
                      provider !== undefined ? `${model.label}, ${provider}` : model.label
                    }
                    tabIndex={!disabled && model.id === tabbableId ? 0 : -1}
                    disabled={disabled || model.disabled === true}
                    className={cn(ROW_CLASS, 'aria-checked:bg-accent')}
                    onClick={() => onSelect(model.id)}
                  >
                    <span className="min-w-0 flex-1 truncate">{model.label}</span>
                    {provider !== undefined ? (
                      <span className="max-w-32 shrink-0 truncate text-xs text-muted-foreground">
                        {provider}
                      </span>
                    ) : null}
                    {model.id === selected ? (
                      <Check className="size-3.5 shrink-0" aria-hidden />
                    ) : null}
                  </button>
                </TooltipTrigger>
                <TooltipContent className="max-w-80 break-all">
                  <span className="font-mono">{model.id}</span>
                  {model.description && model.description !== provider && (
                    <p>{model.description}</p>
                  )}
                </TooltipContent>
              </Tooltip>
            ))
          )}
        </div>
      </div>
    </div>
  )
}
