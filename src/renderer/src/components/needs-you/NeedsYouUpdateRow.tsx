import { useState } from 'react'
import { CircleX, ExternalLink } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/lib/ipc-error'
import { cn } from '@/lib/utils'
import { startFixChecksAgent } from '@/fork-hosted-review-sitter/fix-checks-agent-launch'
import type { NeedsYouEntry } from '@/store/slices/needs-you/needs-you-view'
import { clearNeedsYouUpdates } from './needs-you-client'
import { goToNeedsYouSource } from './needs-you-navigation'
import {
  goToLabelFor,
  isRemoteEntry,
  needsYouItemTitle,
  needsYouOriginPath,
  needsYouUpdateGlyph
} from './needs-you-presentation'
import { useNeedsYouFailingChecks, type NeedsYouFailingCheck } from './needs-you-failing-checks'
import { formatWaitTime } from './needs-you-time'

function clearUpdate(entry: NeedsYouEntry): Promise<void> {
  return clearNeedsYouUpdates(entry.host, { itemIds: [entry.item.id] }).then(
    () => undefined,
    (caught: unknown) => {
      toast.error(
        readIpcErrorDetail(caught) ??
          translate('components.needsYou.clearFailed', "Couldn't clear that update.")
      )
    }
  )
}

function FailingChecks({ checks }: { checks: readonly NeedsYouFailingCheck[] }): React.JSX.Element {
  if (checks.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        {translate(
          'components.needsYou.failedChecksUnknown',
          'Open the PR to see which checks failed'
        )}
      </p>
    )
  }
  return (
    <ul
      data-needs-you-checks=""
      className="flex flex-col rounded-md border border-border bg-background text-xs"
    >
      {checks.map(({ key, name, errorLine }) => (
        <li
          key={key}
          className="flex items-start gap-2 border-t border-border px-2.25 py-1.75 first:border-t-0"
        >
          <CircleX aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-agent-failed" />
          <span className="flex min-w-0 flex-col gap-0.5 [overflow-wrap:anywhere]">
            <span data-needs-you-check-name="">{name}</span>
            {errorLine === null ? null : (
              <span className="font-mono text-muted-foreground">{errorLine}</span>
            )}
          </span>
        </li>
      ))}
    </ul>
  )
}

/** Hands a red PR's failing checks to an agent in its own worktree; only where this machine owns it. */
function canAskAgentToFix(entry: NeedsYouEntry): boolean {
  const { item } = entry
  return (
    item.kind === 'ci-failing' &&
    !isRemoteEntry(entry) &&
    typeof item.source.repoId === 'string' &&
    typeof (item.origin?.worktreeId ?? item.source.worktreeId) === 'string'
  )
}

function askAgentToFix(entry: NeedsYouEntry, checks: readonly NeedsYouFailingCheck[]): void {
  const { item } = entry
  const repoId = item.source.repoId
  const worktreeId = item.origin?.worktreeId ?? item.source.worktreeId
  if (repoId === undefined || worktreeId === undefined) {
    return
  }
  const failing =
    checks.length > 0
      ? checks
          .map(({ name, errorLine }) => (errorLine === null ? name : `${name}: ${errorLine}`))
          .join('\n')
      : needsYouItemTitle(item)
  void startFixChecksAgent({
    repoId,
    worktreeId,
    launchSource: 'sidebar',
    basePrompt: translate(
      'components.needsYou.fixPrompt',
      'These checks are failing on this branch. Find the cause and fix it.\n\n{{checks}}',
      { checks: failing }
    )
  })
}

/**
 * One update: a glyph, its title and where it happened, with Done on hover. Its title expands the
 * row in place; opening the source clears it, as does Done.
 */
export function NeedsYouUpdateRow({
  entry,
  now,
  expanded,
  onToggleExpanded
}: {
  entry: NeedsYouEntry
  now: number
  expanded: boolean
  onToggleExpanded: () => void
}): React.JSX.Element {
  const { item } = entry
  const glyph = needsYouUpdateGlyph(item.kind)
  const origin = needsYouOriginPath(entry)
  const [pending, setPending] = useState(false)
  const isCiFailing = item.kind === 'ci-failing'
  const failingChecks = useNeedsYouFailingChecks(entry, expanded && isCiFailing)
  const goTo = (): void => {
    if (goToNeedsYouSource(entry)) {
      setPending(true)
      void clearUpdate(entry).finally(() => setPending(false))
    }
  }
  return (
    <div
      role="listitem"
      data-needs-you-update=""
      data-item-kind={item.kind}
      data-expanded={expanded ? 'true' : undefined}
      className={cn(
        'group/update grid grid-cols-[44px_1fr_auto] items-center gap-x-2.5 border-t border-border py-1.75 pr-3 pl-2 first:border-t-0 hover:bg-accent/55',
        expanded && 'items-start bg-background'
      )}
    >
      <span
        className={cn('flex justify-end', expanded && 'pt-0.5', glyph.className)}
        role="img"
        aria-label={glyph.label}
      >
        <glyph.Icon aria-hidden="true" className="size-3.5" />
      </span>
      <div className="flex min-w-0 flex-col gap-1.5">
        <div className="min-w-0">
          <button
            type="button"
            aria-expanded={expanded}
            onClick={onToggleExpanded}
            className={cn(
              'block max-w-full rounded-sm text-left text-sm hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
              expanded ? '[overflow-wrap:anywhere]' : 'truncate'
            )}
          >
            {needsYouItemTitle(item)}
          </button>
          <small className="block truncate text-xs text-muted-foreground" title={origin.full}>
            {[origin.place, formatWaitTime(now - item.waitStartAt)].join(' · ')}
          </small>
        </div>
        {expanded ? (
          <div className="flex flex-col gap-2">
            {isCiFailing ? (
              <FailingChecks checks={failingChecks} />
            ) : item.context ? (
              <p className="text-xs whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">
                {item.context}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center gap-1.5">
              {canAskAgentToFix(entry) ? (
                <Button
                  type="button"
                  size="xs"
                  variant="secondary"
                  onClick={() => askAgentToFix(entry, failingChecks)}
                >
                  {translate('components.needsYou.askAgentToFix', 'Ask an agent to fix')}
                </Button>
              ) : null}
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={pending}
                onClick={() => void clearUpdate(entry)}
              >
                {translate('components.needsYou.done', 'Done')}
              </Button>
              <Button type="button" size="xs" variant="ghost" disabled={pending} onClick={goTo}>
                {goToLabelFor(item)}
                <ExternalLink aria-hidden="true" />
              </Button>
            </div>
          </div>
        ) : null}
      </div>
      {expanded ? null : (
        <div className="opacity-0 transition-opacity group-focus-within/update:opacity-100 group-hover/update:opacity-100">
          <Button type="button" size="xs" variant="ghost" onClick={() => void clearUpdate(entry)}>
            {translate('components.needsYou.done', 'Done')}
          </Button>
        </div>
      )}
    </div>
  )
}
