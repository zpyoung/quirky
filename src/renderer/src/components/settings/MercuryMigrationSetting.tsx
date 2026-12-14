import { useState } from 'react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import type { MercuryProfiles } from '@/runtime/use-mercury-profiles'
import {
  mercuryMigrationBlockText,
  type MercuryMigrationBlock,
  type MercuryMigrationDiagnostics,
  type MercuryMigrationRun,
  type MercuryMigrationSlotPlan,
  type MercuryMigrationStatus
} from '../../../../shared/mercury-migration'
import { mercuryBlockText } from '../../../../shared/mercury-profiles'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import { formatMercuryMicros } from './MercurySpendControls'

type Props = { host: RuntimeClientTarget; profiles: MercuryProfiles }

/** Blockers the review and the interrupted notice explain on their own. */
const SHOWN_ELSEWHERE: ReadonlySet<MercuryMigrationBlock> = new Set(['run-interrupted'])

/**
 * Moving this host's Avatar and Bots to Mercury and back as one reviewed step: the preview you
 * join, the gates still closed, a run that stopped partway, and redacted diagnostics to share.
 * Hidden on a host that predates the migration, where each profile keeps its own engine control.
 */
export function MercuryMigrationSetting({ host, profiles }: Props): React.JSX.Element | null {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [reviewing, setReviewing] = useState(false)
  const [rollingBack, setRollingBack] = useState(false)
  const [diagnostics, setDiagnostics] = useState<string | null>(null)
  const status = profiles.migration
  if (profiles.migrationSupported !== true || !status) {
    return null
  }
  const run = (method: string, params: object): void => {
    setBusy(true)
    setError(null)
    void profiles
      .change(method, params)
      .catch((caught: unknown) =>
        setError(caught instanceof Error ? caught.message : String(caught))
      )
      .finally(() => setBusy(false))
  }
  const showDiagnostics = (): void => {
    void callRuntimeRpc<MercuryMigrationDiagnostics>(host, 'mercuryMigration.diagnostics', {})
      .then((report) => setDiagnostics(JSON.stringify(report, null, 2)))
      .catch((caught: unknown) =>
        setError(caught instanceof Error ? caught.message : String(caught))
      )
  }
  const onMercury = status.slots.filter((slot) => slot.engine === 'mercury').length
  const interrupted = status.lastRun?.phase === 'interrupted'
  const blockers = status.blockers.filter((block) => !SHOWN_ELSEWHERE.has(block))
  return (
    <div className="flex flex-col gap-3" data-testid="mercury-migration">
      {status.stage === 'preview' ? (
        <div className="flex items-center justify-between gap-4">
          <div className="flex min-w-0 flex-col gap-0.5">
            <Label htmlFor="mercury-preview">
              {translate('components.mercury-migration.preview', 'Try Mercury (preview)')}
            </Label>
            <span className="text-xs text-muted-foreground">
              {translate(
                'components.mercury-migration.previewHint',
                'Lets you move the avatar and bots on this host to Mercury. Claude stays available.'
              )}
            </span>
          </div>
          <Switch
            id="mercury-preview"
            checked={status.previewEnrolled}
            disabled={busy}
            onCheckedChange={(enrolled) => run('mercuryMigration.setPreview', { enrolled })}
          />
        </div>
      ) : null}
      <div className="flex flex-col gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <Label>{translate('components.mercury-migration.title', 'Move to Mercury')}</Label>
          <span className="text-xs text-muted-foreground" data-testid="mercury-migration-state">
            {decisionText(status, onMercury)}
          </span>
          {blockers.map((block) => (
            <span key={block} className="text-xs text-muted-foreground">
              {mercuryMigrationBlockText(block)}
            </span>
          ))}
          {status.lastRun ? (
            <span className="text-[11px] text-muted-foreground tabular-nums">
              {runSummary(status.lastRun)}
            </span>
          ) : null}
          {status.lastRun
            ? heldSpendLines(status.lastRun).map((line) => (
                <span
                  key={line}
                  className="text-[11px] text-muted-foreground tabular-nums"
                  data-testid="mercury-migration-held-spend"
                >
                  {line}
                </span>
              ))
            : null}
        </div>
        <div className="flex flex-wrap items-center gap-2" data-testid="mercury-migration-actions">
          {status.offer ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => run('mercuryMigration.decline', {})}
            >
              {translate('components.mercury-migration.decline', 'Keep Claude')}
            </Button>
          ) : null}
          {onMercury > 0 || status.decision === 'migrated' || interrupted ? (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => setRollingBack(true)}
            >
              {translate('components.mercury-migration.rollback', 'Move back to Claude…')}
            </Button>
          ) : null}
          <Button
            size="sm"
            variant={status.offer ? 'default' : 'outline'}
            disabled={busy}
            onClick={() => setReviewing(true)}
          >
            {interrupted
              ? translate('components.mercury-migration.continue', 'Continue migration…')
              : translate('components.mercury-migration.review', 'Review move…')}
          </Button>
        </div>
      </div>
      {interrupted ? (
        <div className="flex items-center gap-2" role="status">
          <Badge variant="outline">
            {translate('components.mercury-migration.interrupted', 'Interrupted')}
          </Badge>
          <span className="text-xs text-muted-foreground">
            {mercuryMigrationBlockText('run-interrupted')}
          </span>
        </div>
      ) : null}
      <div>
        <Button size="sm" variant="link" className="h-auto px-0" onClick={showDiagnostics}>
          {translate('components.mercury-migration.diagnostics', 'Show diagnostics')}
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      <ReviewDialog
        open={reviewing}
        status={status}
        close={() => setReviewing(false)}
        confirm={(reviewed) => {
          setReviewing(false)
          run('mercuryMigration.migrate', { reviewed })
        }}
      />
      <RollbackDialog
        open={rollingBack}
        onMercury={onMercury}
        close={() => setRollingBack(false)}
        confirm={(stopRunning) => {
          setRollingBack(false)
          run('mercuryMigration.rollback', { stopRunning })
        }}
      />
      <DiagnosticsDialog report={diagnostics} close={() => setDiagnostics(null)} />
    </div>
  )
}

function decisionText(status: MercuryMigrationStatus, onMercury: number): string {
  const total = status.slots.length
  switch (status.decision) {
    case 'migrated':
      return onMercury === total
        ? translate('components.mercury-migration.migrated', 'The avatar and bots run on Mercury.')
        : translate(
            'components.mercury-migration.migratedPartly',
            '{{count}} of {{total}} run on Mercury. Review the move to see what the rest need.',
            { count: onMercury, total }
          )
    case 'declined':
      return translate(
        'components.mercury-migration.declined',
        'You chose to keep Claude. You can review the move any time.'
      )
    case 'rolled-back':
      return translate(
        'components.mercury-migration.rolledBack',
        'You moved back to Claude. Mercury stores stay on this host.'
      )
    case 'undecided':
      if (status.defaultEngine === 'mercury') {
        return translate(
          'components.mercury-migration.newInstall',
          'New profiles start on Mercury. Nothing runs or charges until you add a key and allow API charges.'
        )
      }
      // a first run cut short leaves some profiles moved before any decision was recorded
      if (onMercury > 0) {
        return translate(
          'components.mercury-migration.migratedPartly',
          '{{count}} of {{total}} run on Mercury. Review the move to see what the rest need.',
          { count: onMercury, total }
        )
      }
      return status.stage === 'default'
        ? translate(
            'components.mercury-migration.offerDefault',
            'Mercury is now the recommended engine for the avatar and bots. Nothing moves until you review it.'
          )
        : translate(
            'components.mercury-migration.undecided',
            'The avatar and bots run on Claude. Nothing moves until you review it.'
          )
  }
}

function runSummary(run: MercuryMigrationRun): string {
  const count = (result: MercuryMigrationRun['slots'][number]['result']): number =>
    run.slots.filter((slot) => slot.result === result).length
  const ambiguous = run.slots.reduce((sum, slot) => sum + (slot.ambiguous ?? 0), 0)
  return translate(
    'components.mercury-migration.lastRun',
    'Last run {{id}}: {{moved}} moved, {{blocked}} waiting, {{busy}} busy, {{ambiguous}} unsettled Mercury turns kept.',
    {
      id: run.correlationId.slice(0, 8),
      moved: count('moved'),
      blocked: count('blocked'),
      busy: count('busy'),
      ambiguous
    }
  )
}

/** What the spend still held when profiles left Mercury in `run` comes to, as the record showed
 *  it then, and whether each one's stop was confirmed; leaving released none of it. */
function heldSpendLines(run: MercuryMigrationRun): string[] {
  const left = run.slots.filter((slot) => slot.from === 'mercury' && slot.result === 'moved')
  const known = left.flatMap((slot) => (slot.unresolved ? [slot.unresolved] : []))
  const calls = known.reduce((sum, held) => sum + held.inFlightCalls + held.uncertainCalls, 0)
  const micros = known.reduce((sum, held) => sum + held.heldMicros, 0)
  const unknown = left.length - known.length
  const lines: string[] = []
  if (calls > 0) {
    lines.push(
      translate(
        'components.mercury-migration.heldSpend',
        '{{calls}} Mercury calls had not settled and still hold {{amount}} against your limits.',
        { calls, amount: formatMercuryMicros(micros) }
      )
    )
  }
  const unstopped = left.filter((slot) => slot.stopConfirmed === false).length
  if (unstopped > 0) {
    lines.push(
      translate(
        'components.mercury-migration.stopUnconfirmed',
        "Quirky couldn't confirm Mercury stopped for {{count}} of them. Quit and reopen Quirky to stop it.",
        { count: unstopped }
      )
    )
  }
  if (unknown > 0) {
    lines.push(
      translate(
        'components.mercury-migration.heldSpendUnknown',
        "Quirky couldn't read the spend still held by {{count}} of the profiles that left Mercury.",
        { count: unknown }
      )
    )
  }
  return lines
}

function slotState(slot: MercuryMigrationSlotPlan): string {
  if (slot.engine === 'mercury') {
    return translate('components.mercury-migration.slotOnMercury', 'Already on Mercury')
  }
  if (slot.block !== null) {
    return mercuryBlockText(slot.block)
  }
  return slot.spendBlock === null
    ? translate('components.mercury-migration.slotReady', 'Ready to move')
    : mercuryBlockText(slot.spendBlock.reason)
}

function ReviewDialog({
  open,
  status,
  close,
  confirm
}: {
  open: boolean
  status: MercuryMigrationStatus
  close: () => void
  confirm: (reviewed: string[]) => void
}): React.JSX.Element {
  const blockers = status.blockers.filter((block) => !SHOWN_ELSEWHERE.has(block))
  const ready = status.slots.filter(
    (slot) => slot.engine === 'claude' && slot.block === null && slot.spendBlock === null
  )
  const sentOnly = ready.some((slot) => !slot.unattendedReady)
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : close())}>
      <DialogContent surface="security" scrollable>
        <DialogHeader>
          <DialogTitle>
            {translate(
              'components.mercury-migration.reviewTitle',
              'Move the avatar and bots to Mercury?'
            )}
          </DialogTitle>
          <DialogDescription>
            {translate(
              'components.mercury-migration.reviewBody',
              "Each profile runs on its own Anthropic API key and is billed to your Anthropic account. Claude conversations stay readable here and are never copied. No API key, private memory or tool access is imported. A profile that's busy or still needs a key stays on Claude."
            )}
          </DialogDescription>
        </DialogHeader>
        <ul className="flex flex-col gap-2" data-testid="mercury-migration-plan">
          {status.slots.map((slot) => (
            <li key={slot.profileKey} className="flex items-start justify-between gap-4">
              <span className="w-2/5 min-w-0 shrink-0 truncate text-sm">{slot.label}</span>
              <span className="flex min-w-0 flex-1 flex-col items-end gap-0.5 text-right text-xs text-muted-foreground">
                <span>{slotState(slot)}</span>
                {slot.spendBlock && (slot.block !== null || slot.engine === 'mercury') ? (
                  <span data-testid="mercury-migration-spend-block">
                    {mercuryBlockText(slot.spendBlock.reason)}
                  </span>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
        {sentOnly ? (
          <p className="text-xs text-muted-foreground" data-testid="mercury-migration-sent-only">
            {mercuryBlockText('unattended-unmetered')}
          </p>
        ) : null}
        {blockers.map((block) => (
          <p key={block} className="text-xs text-muted-foreground">
            {mercuryMigrationBlockText(block)}
          </p>
        ))}
        <DialogFooter>
          <Button variant="ghost" onClick={close}>
            {translate('components.mercury-migration.cancel', 'Cancel')}
          </Button>
          <Button
            disabled={blockers.length > 0 || ready.length === 0}
            onClick={() => confirm(status.slots.map((slot) => slot.profileKey))}
          >
            {translate('components.mercury-migration.confirm', 'Move {{count}} to Mercury', {
              count: ready.length
            })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function RollbackDialog({
  open,
  onMercury,
  close,
  confirm
}: {
  open: boolean
  onMercury: number
  close: () => void
  confirm: (stopRunning: boolean) => void
}): React.JSX.Element {
  const [stopRunning, setStopRunning] = useState(false)
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : close())}>
      <DialogContent surface="security">
        <DialogHeader>
          <DialogTitle>
            {translate(
              'components.mercury-migration.rollbackTitle',
              'Move the avatar and bots back to Claude?'
            )}
          </DialogTitle>
          <DialogDescription>
            {translate(
              'components.mercury-migration.rollbackBody',
              '{{count}} profiles leave Mercury. Claude picks up with its own history. Mercury stores stay on this host, and a turn that had not finished stays there for Mercury to settle if you come back.',
              { count: onMercury }
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="flex items-center justify-between gap-4">
          <Label htmlFor="mercury-rollback-stop">
            {translate(
              'components.mercury-migration.stopRunning',
              'Stop Mercury turns that are still running'
            )}
          </Label>
          <Switch
            id="mercury-rollback-stop"
            checked={stopRunning}
            onCheckedChange={setStopRunning}
          />
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={close}>
            {translate('components.mercury-migration.cancel', 'Cancel')}
          </Button>
          <Button onClick={() => confirm(stopRunning)}>
            {translate('components.mercury-migration.rollbackConfirm', 'Move back to Claude')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function DiagnosticsDialog({
  report,
  close
}: {
  report: string | null
  close: () => void
}): React.JSX.Element {
  const copy = (): void => {
    if (report === null) {
      return
    }
    void window.api.ui
      .writeClipboardText(report)
      .then(() =>
        toast.success(translate('components.mercury-migration.copied', 'Diagnostics copied'))
      )
      .catch(() =>
        toast.error(translate('components.mercury-migration.copyFailed', 'Could not copy.'))
      )
  }
  return (
    <Dialog open={report !== null} onOpenChange={(next) => (next ? undefined : close())}>
      <DialogContent scrollable>
        <DialogHeader>
          <DialogTitle>
            {translate('components.mercury-migration.diagnosticsTitle', 'Migration diagnostics')}
          </DialogTitle>
          <DialogDescription>
            {translate(
              'components.mercury-migration.diagnosticsBody',
              'No API key, key fingerprint, name, prompt or file path is included.'
            )}
          </DialogDescription>
        </DialogHeader>
        <pre
          className="max-h-80 overflow-auto scrollbar-sleek rounded-md bg-muted p-3 font-mono text-[11px]"
          data-testid="mercury-migration-diagnostics"
        >
          {report}
        </pre>
        <DialogFooter>
          <Button variant="ghost" onClick={close}>
            {translate('components.mercury-migration.close', 'Close')}
          </Button>
          <Button onClick={copy}>{translate('components.mercury-migration.copy', 'Copy')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
