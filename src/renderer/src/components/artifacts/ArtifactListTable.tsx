import { ArrowDown, ArrowUp } from 'lucide-react'
import { Checkbox } from '@/components/ui/checkbox'
import { formatBytes } from '@/components/status-bar/workspace-space-format'
import { translate } from '@/i18n/i18n'
import { formatUiRelativeTime } from '@/i18n/relative-time-format'
import { cn } from '@/lib/utils'
import type { LocalArtifact } from '../../../../shared/local-artifacts'
import {
  artifactSelectionKey,
  type ArtifactSort,
  type ArtifactSortField
} from './artifact-list-view'

const DATE_TIME = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

export function ArtifactListTable({
  artifacts,
  sort,
  onSort,
  checked,
  onToggle,
  onToggleAll,
  onReveal
}: {
  artifacts: readonly LocalArtifact[]
  sort: ArtifactSort
  onSort: (field: ArtifactSortField) => void
  checked: ReadonlySet<string>
  onToggle: (key: string, range: boolean) => void
  onToggleAll: () => void
  onReveal: (artifact: LocalArtifact) => void
}): React.JSX.Element {
  const columns = [
    {
      field: 'name',
      label: translate('auto.components.artifacts.name', 'Name'),
      className: 'w-full'
    },
    {
      field: 'type',
      label: translate('auto.components.artifacts.type', 'Type'),
      className: 'hidden @xl/artifacts:table-cell'
    },
    {
      field: 'size',
      label: translate('auto.components.artifacts.size', 'Size'),
      className: 'hidden text-right @xl/artifacts:table-cell'
    },
    {
      field: 'updatedAt',
      label: translate('auto.components.artifacts.updated', 'Updated'),
      className: 'text-right'
    },
    {
      field: 'expiresAt',
      label: translate('auto.components.artifacts.expires', 'Expires'),
      className: 'hidden text-right @xl/artifacts:table-cell'
    }
  ] satisfies readonly { field: ArtifactSortField; label: string; className: string }[]
  const now = Date.now()
  return (
    <div className="scrollbar-sleek min-h-0 flex-1 overflow-auto">
      <table className="w-full table-auto border-separate border-spacing-0 text-sm">
        <caption className="sr-only">
          {translate('auto.components.artifacts.title', 'Artifacts')}
        </caption>
        <thead className="sticky top-0 z-10 bg-card text-muted-foreground">
          <tr>
            <th scope="col" className="border-b border-border py-2 pr-1 pl-4 align-middle sm:pl-6">
              <Checkbox
                aria-label={translate(
                  'auto.components.artifacts.selectAll',
                  'Select all matching artifacts'
                )}
                checked={
                  checked.size === 0
                    ? false
                    : checked.size === artifacts.length
                      ? true
                      : 'indeterminate'
                }
                onCheckedChange={onToggleAll}
                className="align-middle"
              />
            </th>
            {columns.map(({ field, label, className }) => {
              const direction = sort.field === field ? sort.direction : undefined
              return (
                <th
                  key={field}
                  scope="col"
                  aria-sort={direction}
                  className={cn(
                    'border-b border-border px-3 py-2 text-left whitespace-nowrap last:pr-4 sm:last:pr-6',
                    className
                  )}
                >
                  <button
                    type="button"
                    onClick={() => onSort(field)}
                    className={cn(
                      'inline-flex items-center gap-1 rounded-sm text-xs font-medium hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                      direction && 'text-foreground'
                    )}
                  >
                    {label}
                    {direction === 'ascending' && <ArrowUp className="size-3" aria-hidden="true" />}
                    {direction === 'descending' && (
                      <ArrowDown className="size-3" aria-hidden="true" />
                    )}
                  </button>
                </th>
              )
            })}
          </tr>
        </thead>
        <tbody>
          {artifacts.map((artifact) => {
            const key = artifactSelectionKey(artifact)
            const selected = checked.has(key)
            const { name, type, size, updatedAt, expiresAt } = artifact
            return (
              <tr
                key={key}
                data-current={selected || undefined}
                className={cn('hover:bg-accent', selected && 'bg-accent text-accent-foreground')}
              >
                <td className="border-b border-border py-2 pr-1 pl-4 align-middle sm:pl-6">
                  <Checkbox
                    aria-label={translate(
                      'auto.components.artifacts.selectNamed',
                      'Select {{name}}',
                      { name }
                    )}
                    checked={selected}
                    onMouseDown={(event) => {
                      if (event.shiftKey) {
                        event.preventDefault()
                      }
                    }}
                    onClick={(event) => onToggle(key, event.shiftKey)}
                    onKeyDown={(event) => {
                      if (event.key === ' ' && event.shiftKey) {
                        event.preventDefault()
                        if (!event.repeat) {
                          onToggle(key, true)
                        }
                      }
                    }}
                    className="scroll-mt-12 align-middle"
                  />
                </td>
                <td className="w-full max-w-0 border-b border-border px-3 py-2">
                  <button
                    type="button"
                    title={name}
                    aria-label={translate(
                      'auto.components.artifacts.revealNamed',
                      'Show {{name}} in Finder',
                      { name }
                    )}
                    className="block max-w-full scroll-mt-12 truncate rounded-sm text-left font-medium hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    onClick={() => onReveal(artifact)}
                  >
                    {name}
                  </button>
                </td>
                <td
                  className="hidden max-w-40 truncate border-b border-border px-3 py-2 text-muted-foreground @xl/artifacts:table-cell"
                  title={type}
                >
                  {type}
                </td>
                <td className="hidden border-b border-border px-3 py-2 text-right whitespace-nowrap text-muted-foreground tabular-nums @xl/artifacts:table-cell">
                  {formatBytes(size)}
                </td>
                <td
                  className="border-b border-border px-3 py-2 pr-4 text-right whitespace-nowrap text-muted-foreground @xl/artifacts:pr-3"
                  title={DATE_TIME.format(updatedAt)}
                >
                  {formatUiRelativeTime(updatedAt - now)}
                </td>
                <td
                  className="hidden border-b border-border px-3 py-2 pr-4 text-right whitespace-nowrap text-muted-foreground @xl/artifacts:table-cell sm:pr-6"
                  title={expiresAt === null ? undefined : DATE_TIME.format(expiresAt)}
                >
                  {expiresAt === null
                    ? '—'
                    : expiresAt <= now
                      ? translate('auto.components.artifacts.expired', 'Expired')
                      : formatUiRelativeTime(expiresAt - now)}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
