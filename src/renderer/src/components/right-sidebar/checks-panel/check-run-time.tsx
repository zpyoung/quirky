import React, { useMemo, useState } from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useNow } from '@/hooks/use-now'
import { translate, getIntlLocale } from '@/i18n/i18n'
import { formatUiRelativeTime } from '@/i18n/relative-time-format'
import { formatCheckTimestamp } from '@/components/github/pr-check-presentation'
import type { PRCheckDetail } from '../../../../../shared/github/check-types'

const MINUTE_MS = 60_000

type CheckRunTimeFacts = {
  /** When the check last moved: its finish, or its start while it still runs. */
  whenMs: number
  running: boolean
  durationMs: number | null
  details: string[]
}

function parseTime(value: string | undefined): number | null {
  if (!value) {
    return null
  }
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : null
}

function formatNarrowUnit(value: number, unit: 'hour' | 'minute' | 'second'): string {
  return new Intl.NumberFormat(getIntlLocale(), {
    style: 'unit',
    unit,
    unitDisplay: 'narrow'
  }).format(value)
}

function formatRunDuration(durationMs: number): string {
  const totalSeconds = Math.floor(durationMs / 1000)
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (hours > 0) {
    return [formatNarrowUnit(hours, 'hour'), minutes ? formatNarrowUnit(minutes, 'minute') : '']
      .filter(Boolean)
      .join(' ')
  }
  if (minutes > 0) {
    return [formatNarrowUnit(minutes, 'minute'), seconds ? formatNarrowUnit(seconds, 'second') : '']
      .filter(Boolean)
      .join(' ')
  }
  return formatNarrowUnit(seconds, 'second')
}

export function getCheckRunTimeFacts(
  check: Pick<PRCheckDetail, 'status' | 'startedAt' | 'completedAt'>
): CheckRunTimeFacts | null {
  const startedMs = parseTime(check.startedAt)
  const completedMs = parseTime(check.completedAt)
  const running = check.status !== 'completed'
  // A finished check without a finish time has no honest "when"; its start would misdate the result.
  const whenMs = running ? startedMs : completedMs
  if (whenMs === null) {
    return null
  }
  const details: string[] = []
  const started = formatCheckTimestamp(check.startedAt)
  const finished = running ? null : formatCheckTimestamp(check.completedAt)
  if (started) {
    details.push(
      translate(
        'auto.components.right.sidebar.checks.panel.content.runStarted',
        'Started {{time}}',
        { time: started }
      )
    )
  }
  if (finished) {
    details.push(
      translate(
        'auto.components.right.sidebar.checks.panel.content.runFinished',
        'Finished {{time}}',
        { time: finished }
      )
    )
  }
  const durationMs =
    !running && startedMs !== null && completedMs !== null ? completedMs - startedMs : null
  return { whenMs, running, durationMs, details }
}

/** The age beside a finished check, or how long a running one has been going. */
export function formatCheckRunAge(facts: CheckRunTimeFacts, nowMs: number): string {
  const ageMs = Math.max(0, nowMs - facts.whenMs)
  if (!facts.running) {
    return formatUiRelativeTime(-ageMs)
  }
  // Whole minutes only: the label moves on the 30 s clock, so seconds would read as stale.
  return ageMs < MINUTE_MS
    ? `<${formatNarrowUnit(1, 'minute')}`
    : formatRunDuration(Math.floor(ageMs / MINUTE_MS) * MINUTE_MS)
}

export function CheckRunTime({ check }: { check: PRCheckDetail }): React.JSX.Element | null {
  const { status, startedAt, completedAt } = check
  const facts = useMemo(
    () => getCheckRunTimeFacts({ status, startedAt, completedAt }),
    [status, startedAt, completedAt]
  )
  // Rows without a dated time do not listen to the shared clock.
  // An idle shared clock still holds its last tick until its subscription effect runs; never paint that.
  const [mountedAt] = useState(() => Date.now())
  const nowMs = Math.max(useNow(30_000, facts !== null), mountedAt)
  if (!facts) {
    return null
  }
  // Under a second (skipped and instant runs report equal times) says nothing useful.
  const duration =
    facts.durationMs !== null && facts.durationMs >= 1000
      ? formatRunDuration(facts.durationMs)
      : null
  const age = formatCheckRunAge(facts, nowMs)
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* Rows narrower than this keep the name, status and link layout; wider ones add the time. */}
        <span className="hidden min-w-0 shrink-0 items-center gap-1 text-[11px] whitespace-nowrap text-muted-foreground tabular-nums @[19rem]:flex">
          {duration && <span>{duration} ·</span>}
          <span>{age}</span>
        </span>
      </TooltipTrigger>
      {facts.details.length > 0 && (
        <TooltipContent side="left" sideOffset={4}>
          {facts.details.map((line) => (
            <div key={line}>{line}</div>
          ))}
        </TooltipContent>
      )}
    </Tooltip>
  )
}
