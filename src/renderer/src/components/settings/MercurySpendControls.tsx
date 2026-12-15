import { useState } from 'react'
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
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Progress } from '@/components/ui/progress'
import { Switch } from '@/components/ui/switch'
import { translate } from '@/i18n/i18n'
import { mercurySpendFor, useMercurySpend, type MercurySpend } from '@/runtime/use-mercury-spend'
import type { MercuryProfileTarget } from '../../../../shared/mercury-profiles'
import {
  MERCURY_SPEND_MAX_LIMIT_MICROS,
  MERCURY_SPEND_WARNING_RATIO,
  type MercurySpendPeriod,
  type MercurySpendPeriodTotals
} from '../../../../shared/mercury-spend'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'

const DOLLARS = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

export function formatMercuryMicros(micros: number): string {
  if (micros > 0 && micros < 10_000) {
    return translate('components.mercury-spend.underCent', 'under $0.01')
  }
  return DOLLARS.format(micros / 1_000_000)
}

/** Whole dollars and cents typed by a person, in micro-dollars; null for blank, NaN for nonsense. */
function parseDollars(text: string): number | null {
  const trimmed = text.trim().replace(/^\$/, '')
  if (trimmed === '') {
    return null
  }
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) {
    return Number.NaN
  }
  const micros = Math.round(Number(trimmed) * 1_000_000)
  return micros <= MERCURY_SPEND_MAX_LIMIT_MICROS ? micros : Number.NaN
}

function periodLabel(period: MercurySpendPeriod): string {
  switch (period) {
    case 'day':
      return translate('components.mercury-spend.day', 'Today')
    case 'week':
      return translate('components.mercury-spend.week', 'This week')
    case 'month':
      return translate('components.mercury-spend.month', 'This month')
  }
}

type Raise = { period: MercurySpendPeriod; from: number | null; to: number | null }

type Props = {
  host: RuntimeClientTarget
  /** One profile's limits and controls; null for the limits every profile shares. */
  target: MercuryProfileTarget | null
  profileKey: string | null
}

/**
 * What Mercury may spend through one profile, or through all of them together: limits by period,
 * the projected and settled estimates they are checked against, a per-turn cap and the opt-in for
 * work you didn't send. Raising or removing a limit asks first.
 */
export function MercurySpendControls({
  host,
  target,
  profileKey
}: Props): React.JSX.Element | null {
  const spend = useMercurySpend(host, true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [raise, setRaise] = useState<Raise | null>(null)
  if (spend.supported !== true || !spend.summary) {
    return null
  }
  const profile = profileKey === null ? null : mercurySpendFor(spend.summary, profileKey)
  if (profileKey !== null && !profile) {
    return null
  }
  const periods = profile ? profile.periods : spend.summary.shared
  const run = (method: string, params: object): void => {
    setBusy(true)
    setError(null)
    void spend
      .change(method, params)
      .catch((caught: unknown) =>
        setError(caught instanceof Error ? caught.message : String(caught))
      )
      .finally(() => setBusy(false))
  }
  const apply = (change: Raise): void =>
    run('mercurySpend.setLimit', {
      target,
      period: change.period,
      amountMicros: change.to,
      expectedMicros: change.from
    })
  const ask = (change: Raise): void => {
    const raises = change.to === null || (change.from !== null && change.to > change.from)
    if (raises && change.from !== null) {
      setRaise(change)
    } else if (change.from !== change.to) {
      apply(change)
    }
  }
  const scopeId = profileKey ?? 'shared'
  const isFlat = profile?.billing?.kind === 'flat'
  const isUnknownCost = profile?.unknownCost === true
  const limited = profile ? profile.periods.some((totals) => totals.limitMicros !== null) : false
  const sharedLimited = spend.summary.shared.some((totals) => totals.limitMicros !== null)
  const missingRatesLimited =
    profile?.billing?.kind === 'token' &&
    !profile.billing.rates &&
    (limited || sharedLimited || profile.controls.turnLimitMicros !== null)
  return (
    <div className="space-y-3" data-testid={`mercury-spend-${scopeId}`}>
      <div className="space-y-1">
        <Label>
          {profile
            ? translate('components.mercury-spend.title', 'Spending limits')
            : translate('components.mercury-spend.sharedTitle', 'Limits shared by Avatar and Bots')}
        </Label>
        {profile ? (
          <p className="text-xs text-muted-foreground" data-testid="mercury-spend-mode">
            {profile.mode === 'hard'
              ? isFlat
                ? translate(
                    'components.mercury-spend.hardFlat',
                    'Mercury names the work behind every call.'
                  )
                : translate(
                    'components.mercury-spend.hard',
                    'Mercury names the work behind every call, so each one is checked against these limits before it is sent.'
                  )
              : translate(
                  'components.mercury-spend.unmetered',
                  'Quirky hasn’t seen this Mercury name the work behind its calls, so none of them may spend on your key yet. A Mercury that can’t name them never runs a turn here.'
                )}
          </p>
        ) : null}
        {isFlat ? (
          <p className="text-xs text-muted-foreground" data-testid="mercury-spend-flat">
            {translate(
              'components.mercury-spend.flatBilling',
              'No per-token pricing. Spending limits don’t apply to this connection; saved limits are kept for token-billed connections. Provider quotas may still apply.'
            )}
          </p>
        ) : profile?.billing?.kind === 'token' && !profile.billing.rates ? (
          <p className="text-xs text-muted-foreground" data-testid="mercury-spend-unknown">
            {missingRatesLimited
              ? translate(
                  'components.mercury-spend.unknownRatesLimited',
                  'Cost unknown. Enter model rates above before sending calls while a spending limit applies.'
                )
              : translate(
                  'components.mercury-spend.unknownRatesHint',
                  'Cost unknown. Rates are needed only when a spending limit applies.'
                )}
          </p>
        ) : profile?.billing?.kind === 'token' ||
          (!profile && spend.summary.provider === 'mixed') ? (
          <p className="text-xs text-muted-foreground">
            {translate(
              'components.mercury-spend.estimateProvider',
              'Limits apply to estimates from known token rates. Earlier calls without rates remain unknown and do not count toward a new limit.'
            )}
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">
            {translate(
              'components.mercury-spend.estimate',
              'Quirky’s estimate from Anthropic list prices ({{version}}). Your Anthropic bill and credit balance are separate, and Claude plan usage isn’t counted here.',
              { version: spend.summary.priceVersion }
            )}
          </p>
        )}
      </div>
      {isFlat ? null : (
        <div className="space-y-3">
          {periods.map((totals) => (
            <PeriodRow
              key={totals.period}
              scopeId={scopeId}
              totals={totals}
              unknownCost={
                totals.unknownCost === true ||
                (isUnknownCost && profile?.billing?.kind === 'token' && !profile.billing.rates)
              }
              busy={busy}
              onLimit={(to) => ask({ period: totals.period, from: totals.limitMicros, to })}
            />
          ))}
        </div>
      )}
      {profile && target ? (
        <ProfileControls spend={spend} profile={profile} target={target} busy={busy} run={run} />
      ) : null}
      {error || spend.error ? (
        <p role="alert" className="text-xs text-destructive">
          {error ?? spend.error}
        </p>
      ) : null}
      <RaiseDialog
        raise={raise}
        close={() => setRaise(null)}
        confirm={(change) => {
          setRaise(null)
          apply(change)
        }}
      />
    </div>
  )
}

function PeriodRow({
  scopeId,
  totals,
  unknownCost,
  busy,
  onLimit
}: {
  scopeId: string
  totals: MercurySpendPeriodTotals
  unknownCost: boolean
  busy: boolean
  onLimit: (micros: number | null) => void
}): React.JSX.Element {
  const [draft, setDraft] = useState<string | null>(null)
  const limit = totals.limitMicros
  const ratio =
    limit === null || limit === 0 ? (limit === 0 ? 1 : 0) : totals.projectedMicros / limit
  const typed = draft === null ? undefined : parseDollars(draft)
  const invalid = typed !== undefined && Number.isNaN(typed)
  const inputId = `mercury-limit-${scopeId}-${totals.period}`
  const hasUnknownZero = unknownCost && totals.projectedMicros === 0 && totals.settledMicros === 0
  return (
    <div className="space-y-1" data-testid={`mercury-spend-period-${totals.period}`}>
      <div className="flex items-center justify-between gap-4">
        <Label htmlFor={inputId} className="text-xs">
          {periodLabel(totals.period)}
        </Label>
        <span className="text-xs tabular-nums text-muted-foreground">
          {hasUnknownZero
            ? limit === null
              ? translate('components.mercury-spend.unknownNoLimit', 'Cost unknown, no limit')
              : translate(
                  'components.mercury-spend.unknownOfLimit',
                  'Cost unknown · limit {{limit}}',
                  {
                    limit: formatMercuryMicros(limit)
                  }
                )
            : unknownCost
              ? limit === null
                ? translate(
                    'components.mercury-spend.noLimitWithUnknown',
                    '{{projected}} + unknown, no limit',
                    { projected: formatMercuryMicros(totals.projectedMicros) }
                  )
                : translate(
                    'components.mercury-spend.ofLimitWithUnknown',
                    '{{projected}} + unknown of {{limit}}',
                    {
                      projected: formatMercuryMicros(totals.projectedMicros),
                      limit: formatMercuryMicros(limit)
                    }
                  )
              : limit === null
                ? translate('components.mercury-spend.noLimit', '{{projected}}, no limit', {
                    projected: formatMercuryMicros(totals.projectedMicros)
                  })
                : translate('components.mercury-spend.ofLimit', '{{projected}} of {{limit}}', {
                    projected: formatMercuryMicros(totals.projectedMicros),
                    limit: formatMercuryMicros(limit)
                  })}
        </span>
      </div>
      {limit !== null ? (
        <Progress
          value={Math.min(100, Math.round(ratio * 100))}
          aria-label={periodLabel(totals.period)}
        />
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[11px] tabular-nums text-muted-foreground">
          {hasUnknownZero
            ? translate('components.mercury-spend.settledUnknown', 'Cost unknown')
            : unknownCost
              ? translate(
                  'components.mercury-spend.settledWithUnknown',
                  '{{settled}} settled · includes calls with unknown cost',
                  { settled: formatMercuryMicros(totals.settledMicros) }
                )
              : translate('components.mercury-spend.settled', '{{settled}} settled', {
                  settled: formatMercuryMicros(totals.settledMicros)
                })}
          {totals.uncertainCalls > 0
            ? translate(
                'components.mercury-spend.uncertain',
                ' · {{amount}} held for {{count}} calls that ended without reporting usage',
                {
                  amount: formatMercuryMicros(totals.uncertainMicros),
                  count: totals.uncertainCalls
                }
              )
            : ''}
        </span>
        {limit !== null && ratio >= 1 ? (
          <Badge
            variant="outline"
            className="border-status-warning-border bg-status-warning-background text-status-warning-foreground"
          >
            {translate('components.mercury-spend.reached', 'Limit reached; calls are refused')}
          </Badge>
        ) : limit !== null && ratio >= MERCURY_SPEND_WARNING_RATIO ? (
          <Badge
            variant="outline"
            className="border-status-warning-border bg-status-warning-background text-status-warning-foreground"
          >
            {translate('components.mercury-spend.near', 'Near the limit')}
          </Badge>
        ) : null}
      </div>
      <div className="flex items-center gap-2">
        <Input
          id={inputId}
          inputMode="decimal"
          className="h-8 w-32 tabular-nums"
          placeholder={translate('components.mercury-spend.limitPlaceholder', 'No limit')}
          aria-invalid={invalid}
          value={draft ?? (limit === null ? '' : (limit / 1_000_000).toFixed(2))}
          disabled={busy}
          onChange={(event) => setDraft(event.target.value)}
        />
        <Button
          size="sm"
          variant="outline"
          disabled={busy || draft === null || invalid}
          onClick={() => {
            if (typed !== undefined && !Number.isNaN(typed)) {
              onLimit(typed)
              setDraft(null)
            }
          }}
        >
          {translate('components.mercury-spend.setLimit', 'Set limit')}
        </Button>
      </div>
    </div>
  )
}

function ProfileControls({
  spend,
  profile,
  target,
  busy,
  run
}: {
  spend: MercurySpend
  profile: NonNullable<ReturnType<typeof mercurySpendFor>>
  target: MercuryProfileTarget
  busy: boolean
  run: (method: string, params: object) => void
}): React.JSX.Element {
  const [draft, setDraft] = useState<string | null>(null)
  const { controls } = profile
  const typed = draft === null ? undefined : parseDollars(draft)
  const invalid = typed !== undefined && Number.isNaN(typed)
  const isFlat = profile.billing?.kind === 'flat'
  const limited = profile.periods.some((totals) => totals.limitMicros !== null)
  const sharedLimited = spend.summary?.shared.some((totals) => totals.limitMicros !== null) ?? false
  const canOptIn = profile.mode === 'hard' && (isFlat || limited || sharedLimited)
  const turnId = `mercury-turn-limit-${profile.profileKey}`
  const unattendedId = `mercury-unattended-${profile.profileKey}`
  return (
    <>
      {isFlat ? null : (
        <div className="space-y-2">
          <div className="space-y-1">
            <Label htmlFor={turnId}>
              {translate('components.mercury-spend.turnLimit', 'Most one turn may spend')}
            </Label>
            <p className="text-xs text-muted-foreground">
              {translate(
                'components.mercury-spend.turnLimitHint',
                'Covers a turn’s calls, retries and delegated work together. Setting one needs a Mercury that names its calls.'
              )}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Input
              id={turnId}
              inputMode="decimal"
              className="h-8 w-32 tabular-nums"
              placeholder={translate('components.mercury-spend.limitPlaceholder', 'No limit')}
              aria-invalid={invalid}
              value={
                draft ??
                (controls.turnLimitMicros === null
                  ? ''
                  : (controls.turnLimitMicros / 1_000_000).toFixed(2))
              }
              disabled={busy || (profile.mode !== 'hard' && controls.turnLimitMicros === null)}
              onChange={(event) => setDraft(event.target.value)}
            />
            <Button
              size="sm"
              variant="outline"
              disabled={busy || draft === null || invalid}
              onClick={() => {
                if (typed !== undefined && !Number.isNaN(typed)) {
                  run('mercurySpend.setControls', {
                    target,
                    revision: controls.revision,
                    turnLimitMicros: typed
                  })
                  setDraft(null)
                }
              }}
            >
              {translate('components.mercury-spend.setLimit', 'Set limit')}
            </Button>
          </div>
        </div>
      )}
      <div className="flex items-start justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-0.5">
          <Label htmlFor={unattendedId}>
            {translate('components.mercury-spend.unattended', 'Allow work you didn’t send')}
          </Label>
          <span className="text-xs text-muted-foreground">
            {isFlat
              ? canOptIn
                ? translate(
                    'components.mercury-spend.unattendedFlatHint',
                    'Wakes, schedules and assignments may run without a message from you. Pausing the profile stops them at once.'
                  )
                : translate(
                    'components.mercury-spend.unattendedFlatBlocked',
                    'Needs a Mercury that names its calls.'
                  )
              : canOptIn
                ? translate(
                    'components.mercury-spend.unattendedHint',
                    'Wakes, schedules and assignments may spend within these limits. Pausing the profile stops them at once.'
                  )
                : translate(
                    'components.mercury-spend.unattendedBlocked',
                    'Needs a Mercury that names its calls and at least one limit in force.'
                  )}
          </span>
        </div>
        <Switch
          id={unattendedId}
          checked={controls.unattended}
          disabled={busy || (!controls.unattended && !canOptIn)}
          onCheckedChange={(unattended) =>
            run('mercurySpend.setControls', { target, revision: controls.revision, unattended })
          }
        />
      </div>
    </>
  )
}

function RaiseDialog({
  raise,
  close,
  confirm
}: {
  raise: Raise | null
  close: () => void
  confirm: (raise: Raise) => void
}): React.JSX.Element {
  return (
    <Dialog open={raise !== null} onOpenChange={(open) => (open ? undefined : close())}>
      <DialogContent surface="security">
        <DialogHeader>
          <DialogTitle>
            {raise?.to === null
              ? translate('components.mercury-spend.removeTitle', 'Remove this limit?')
              : translate('components.mercury-spend.raiseTitle', 'Raise this limit?')}
          </DialogTitle>
          <DialogDescription>
            {raise
              ? translate(
                  'components.mercury-spend.raiseBody',
                  '{{period}}: {{from}} becomes {{to}}. Mercury may spend up to the new amount on your Anthropic API account.',
                  {
                    period: periodLabel(raise.period),
                    from: raise.from === null ? '' : formatMercuryMicros(raise.from),
                    to:
                      raise.to === null
                        ? translate('components.mercury-spend.unlimited', 'no limit')
                        : formatMercuryMicros(raise.to)
                  }
                )
              : null}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="ghost" onClick={close}>
            {translate('components.mercury-profile.cancel', 'Cancel')}
          </Button>
          <Button onClick={() => (raise ? confirm(raise) : close())}>
            {translate('components.mercury-spend.raiseConfirm', 'Change limit')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
