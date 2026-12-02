import type { ReactNode } from 'react'
import type { PluginHostListEntry } from '../../../../preload/api-types'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'

export type PluginHostService = NonNullable<PluginHostListEntry['services']>[number]

type EnvEntry = PluginHostService['env'][number]

type PluginServiceEnvListProps = {
  env: PluginHostService['env']
  /** `matched` groups names under the pattern that selected them; `sources` lists each name with where its value comes from. */
  variant: 'matched' | 'sources'
  /** Patterns to mark as newly requested. */
  highlightPatterns?: ReadonlySet<string>
  /** Extra control rendered at the end of a `sources` row. */
  renderRowAction?: (entry: EnvEntry) => ReactNode
}

function sourceLabel(source: EnvEntry['source']): string {
  switch (source) {
    case 'secret':
      return translate(
        'auto.components.settings.PluginServiceEnvList.sourceSecret',
        'Plugin secret (overrides shell)'
      )
    case 'shell':
      return translate('auto.components.settings.PluginServiceEnvList.sourceShell', 'Login shell')
    case 'unset':
      return translate('auto.components.settings.PluginServiceEnvList.sourceUnset', 'Not set')
  }
}

function groupByPattern(env: EnvEntry[]): { pattern: string; names: string[] }[] {
  const groups = new Map<string, string[]>()
  for (const entry of env) {
    groups.set(entry.pattern, [...(groups.get(entry.pattern) ?? []), entry.name])
  }
  return [...groups].map(([pattern, names]) => ({ pattern, names }))
}

/** Environment variables a plugin service may read, shown by name only and never by value. */
export function PluginServiceEnvList({
  env,
  variant,
  highlightPatterns,
  renderRowAction
}: PluginServiceEnvListProps): React.JSX.Element | null {
  if (env.length === 0) {
    return null
  }
  if (variant === 'sources') {
    return (
      <ul className="divide-y divide-border/50 text-xs">
        {env.map((entry) => (
          <li
            key={entry.name}
            className="grid grid-cols-[minmax(0,12rem)_minmax(0,1fr)] items-center gap-x-3 gap-y-1 py-1.5"
          >
            <span className="truncate font-mono text-[11px]">{entry.name}</span>
            <span className="text-muted-foreground">
              {sourceLabel(entry.source)}
              {entry.pattern.endsWith('*') && entry.pattern !== entry.name ? (
                <span className="font-mono"> ({entry.pattern})</span>
              ) : null}
            </span>
            {renderRowAction ? <div className="col-span-2">{renderRowAction(entry)}</div> : null}
          </li>
        ))}
      </ul>
    )
  }
  return (
    <ul className="space-y-0.5 font-mono text-[11px] leading-5">
      {groupByPattern(env).map(({ pattern, names }) => {
        const added = highlightPatterns?.has(pattern) === true
        const wildcard = pattern.endsWith('*')
        const matchedNames = names.filter((name) => name !== pattern)
        return (
          <li
            key={pattern}
            className={cn(
              'break-words',
              added ? 'font-semibold text-foreground' : 'text-muted-foreground'
            )}
          >
            {wildcard ? (
              <>
                {pattern}
                {matchedNames.length > 0 ? ` → ${matchedNames.join(', ')}` : null}
              </>
            ) : (
              pattern
            )}
            {added ? (
              <span className="ml-1.5 rounded-full border border-foreground/25 px-1.5 text-[10px] font-medium">
                {translate('auto.components.settings.PluginServiceEnvList.added', 'added')}
              </span>
            ) : null}
          </li>
        )
      })}
    </ul>
  )
}
