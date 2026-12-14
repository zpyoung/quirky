import { useState } from 'react'
import { ChevronRight, RotateCcw, Undo2 } from 'lucide-react'
import type {
  MercuryChangeEntry,
  MercuryChangeItem,
  MercuryChangeResource
} from '../../../../shared/mercury-changes'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import { useMercuryChanges } from '@/runtime/use-mercury-changes'
import { useAppStore } from '@/store'
import { openBot } from '../bots/open-bot'
import { useSettingsHostScope } from './settings-host-scope-context'

type StatusTone = 'done' | 'waiting' | 'failed' | 'quiet'

const STATUS_TONE: Record<string, StatusTone> = {
  applied: 'done',
  pending: 'waiting',
  approving: 'waiting',
  applying: 'waiting',
  stale: 'failed',
  refused: 'failed',
  failed: 'failed',
  partial: 'failed',
  rejected: 'quiet',
  expired: 'quiet',
  skipped: 'quiet'
}

const TONE_CLASS: Record<StatusTone, string> = {
  done: 'border-status-success-border bg-status-success-background text-status-success-foreground',
  waiting:
    'border-status-warning-border bg-status-warning-background text-status-warning-foreground',
  failed: 'border-destructive/40 text-destructive',
  quiet: 'border-border text-muted-foreground'
}

function statusLabel(status: string): string {
  switch (status) {
    case 'applied':
      return translate('components.mercury-changes.status.applied', 'Applied')
    case 'pending':
      return translate('components.mercury-changes.status.pending', 'Waiting for you')
    case 'approving':
    case 'applying':
      return translate('components.mercury-changes.status.applying', 'Applying')
    case 'stale':
      return translate('components.mercury-changes.status.stale', 'Changed since proposed')
    case 'refused':
      return translate('components.mercury-changes.status.refused', 'Refused')
    case 'failed':
      return translate('components.mercury-changes.status.failed', 'Failed')
    case 'partial':
      return translate('components.mercury-changes.status.partial', 'Partly applied')
    case 'rejected':
      return translate('components.mercury-changes.status.rejected', 'Declined')
    case 'expired':
      return translate('components.mercury-changes.status.expired', 'Expired')
    case 'skipped':
      return translate('components.mercury-changes.status.skipped', 'Skipped')
    default:
      return status
  }
}

function StatusChip({ status }: { status: string }): React.JSX.Element {
  const tone = STATUS_TONE[status] ?? 'quiet'
  return (
    <span
      data-status={status}
      className={cn(
        'inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-2xs font-medium',
        TONE_CLASS[tone]
      )}
    >
      {statusLabel(status)}
    </span>
  )
}

function resourceLabel(resource: MercuryChangeResource): string {
  switch (resource.kind) {
    case 'bot':
      return translate('components.mercury-changes.resource.bot', 'Bot {{id}}', { id: resource.id })
    case 'pipeline':
      return translate('components.mercury-changes.resource.pipeline', 'Pipeline {{id}}', {
        id: resource.id
      })
    case 'automation':
      return translate('components.mercury-changes.resource.automation', 'Automation')
    case 'settings':
      return translate('components.mercury-changes.resource.settings', 'Settings')
    case 'assignment':
      return translate('components.mercury-changes.resource.assignment', 'Bot assignment')
    default:
      return `${resource.kind} ${resource.id}`
  }
}

/** Opens what a change touched, where this client has a place for it. */
function useResourceOpener(local: boolean): ((resource: MercuryChangeResource) => void) | null {
  const openSettingsTarget = useAppStore((s) => s.openSettingsTarget)
  if (!local) {
    return null
  }
  return (resource) => {
    if (resource.kind === 'bot') {
      openBot(resource.id)
    } else if (resource.kind === 'pipeline') {
      openSettingsTarget({ pane: 'pipelines', repoId: null })
    } else if (resource.kind === 'automation') {
      openSettingsTarget({ pane: 'automations', repoId: null })
    } else if (resource.kind === 'settings') {
      openSettingsTarget({ pane: 'general', repoId: null })
    }
  }
}

const OPENABLE = new Set(['bot', 'pipeline', 'automation', 'settings'])

function ChangeLines({ lines }: { lines: string[] }): React.JSX.Element {
  return (
    <pre
      className="mt-1.5 max-h-64 overflow-auto rounded-md border border-border bg-code-background px-2.5 py-2 font-mono text-2xs leading-relaxed scrollbar-sleek"
      data-testid="mercury-change-lines"
    >
      {lines.map((line, index) => (
        <div
          key={index}
          className={cn(
            'whitespace-pre-wrap',
            line.startsWith('+ ') && 'text-chat-diff-added',
            line.startsWith('- ') && 'text-chat-diff-removed'
          )}
        >
          {line === '' ? ' ' : line}
        </div>
      ))}
    </pre>
  )
}

/** One item; `standalone` is a proposal outside a plan, whose card header already names it. */
function ChangeItemRow({
  item,
  standalone,
  busy,
  onAct,
  onOpen
}: {
  item: MercuryChangeItem
  standalone: boolean
  busy: boolean
  onAct: (method: 'mercuryChanges.retry' | 'mercuryChanges.restore', proposalId: string) => void
  onOpen: ((resource: MercuryChangeResource) => void) | null
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const toggle = (
    <Button
      variant="ghost"
      size="icon-xs"
      aria-expanded={open}
      aria-label={
        open
          ? translate('components.mercury-changes.hideChange', 'Hide the change')
          : translate('components.mercury-changes.showChange', 'Show the change')
      }
      onClick={() => setOpen((value) => !value)}
    >
      <ChevronRight
        className={cn('size-3.5 motion-safe:transition-transform', open && 'rotate-90')}
      />
    </Button>
  )
  const details = (
    <>
      {onOpen !== null && OPENABLE.has(item.resource.kind) ? (
        <Button
          variant="link"
          size="xs"
          className="h-auto px-0 text-xs"
          onClick={() => onOpen(item.resource)}
        >
          {resourceLabel(item.resource)}
        </Button>
      ) : (
        <span>{resourceLabel(item.resource)}</span>
      )}
      {item.reason ? <span className="min-w-0">{item.reason}</span> : null}
      <span className="ml-auto flex items-center gap-1.5">
        {item.canRetry ? (
          <Button
            variant="outline"
            size="xs"
            disabled={busy}
            onClick={() => onAct('mercuryChanges.retry', item.proposalId)}
          >
            <RotateCcw className="size-3" />
            {translate('components.mercury-changes.retry', 'Retry')}
          </Button>
        ) : null}
        {item.canRestore ? (
          <Button
            variant="outline"
            size="xs"
            disabled={busy}
            onClick={() => onAct('mercuryChanges.restore', item.proposalId)}
          >
            <Undo2 className="size-3" />
            {translate('components.mercury-changes.restore', 'Restore')}
          </Button>
        ) : null}
      </span>
    </>
  )
  return (
    <li className="flex flex-col gap-1 py-2" data-testid="mercury-change-item">
      {standalone ? (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {toggle}
          {details}
        </div>
      ) : (
        <>
          <div className="flex items-center gap-2">
            {toggle}
            <span className="min-w-0 flex-1 truncate text-xs">
              {item.key === null ? item.summary : `${item.key}: ${item.summary}`}
            </span>
            <StatusChip status={item.status} />
          </div>
          <div className="flex flex-wrap items-center gap-2 pl-8 text-xs text-muted-foreground">
            {details}
          </div>
        </>
      )}
      {open ? (
        <div className="pl-8">
          <ChangeLines lines={item.change} />
        </div>
      ) : null}
    </li>
  )
}

function proposerLabel(entry: MercuryChangeEntry): string {
  return entry.proposer.role === 'bot'
    ? translate('components.mercury-changes.proposedByBot', 'Proposed by a bot')
    : translate('components.mercury-changes.proposedByAvatar', 'Proposed by the avatar')
}

function EntryCard({
  entry,
  busy,
  onAct,
  onOpen
}: {
  entry: MercuryChangeEntry
  busy: boolean
  onAct: (method: 'mercuryChanges.retry' | 'mercuryChanges.restore', proposalId: string) => void
  onOpen: ((resource: MercuryChangeResource) => void) | null
}): React.JSX.Element {
  const when = new Date(entry.createdAt).toLocaleString()
  return (
    <li
      className="rounded-md border border-border bg-card px-3 py-2"
      data-testid="mercury-change-entry"
      data-kind={entry.kind}
    >
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{entry.title}</span>
        <StatusChip status={entry.status} />
      </div>
      <div className="text-xs text-muted-foreground">
        {proposerLabel(entry)} ·{' '}
        <time dateTime={new Date(entry.createdAt).toISOString()}>{when}</time>
      </div>
      <ul className="divide-y divide-border">
        {entry.items.map((item) => (
          <ChangeItemRow
            key={item.proposalId}
            item={item}
            standalone={entry.kind === 'proposal' && entry.items.length === 1}
            busy={busy}
            onAct={onAct}
            onOpen={onOpen}
          />
        ))}
      </ul>
      {entry.kept.length > 0 ? (
        <p className="pt-1 text-xs text-muted-foreground">
          {translate('components.mercury-changes.kept', 'Kept as they were: {{list}}', {
            list: entry.kept.map(resourceLabel).join(', ')
          })}
        </p>
      ) : null}
    </li>
  )
}

/** What Mercury supervisors proposed on the host the Settings picker names, the progress of each
 *  plan, the exact before and after of every item, and retry or restore. Hidden on a host that
 *  predates Mercury proposals. */
export function MercuryChangesSetting(): React.JSX.Element | null {
  const { scope } = useSettingsHostScope()
  const changes = useMercuryChanges(scope.target, scope.available)
  const [busy, setBusy] = useState(false)
  const onOpen = useResourceOpener(scope.target.kind === 'local')
  if (changes.supported !== true || !scope.available) {
    return null
  }
  const entries = changes.result?.entries ?? []
  const act = (method: 'mercuryChanges.retry' | 'mercuryChanges.restore', proposalId: string) => {
    setBusy(true)
    void changes.act(method, proposalId).finally(() => setBusy(false))
  }
  return (
    <div className="flex flex-col gap-2" data-testid="mercury-changes-setting">
      <div className="flex flex-col gap-0.5">
        <Label>{translate('components.mercury-changes.title', 'Mercury changes')}</Label>
        <span className="text-xs text-muted-foreground">
          {translate(
            'components.mercury-changes.hint',
            'What Mercury proposed and what became of it. Nothing changes until you approve the exact change; a retry or restore asks you again.'
          )}
        </span>
      </div>
      {entries.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {translate('components.mercury-changes.empty', 'Nothing proposed yet.')}
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {entries.map((entry) => (
            <EntryCard key={entry.id} entry={entry} busy={busy} onAct={act} onOpen={onOpen} />
          ))}
        </ul>
      )}
      {changes.error ? (
        <p role="alert" className="text-xs text-destructive">
          {changes.error}
        </p>
      ) : null}
    </div>
  )
}
