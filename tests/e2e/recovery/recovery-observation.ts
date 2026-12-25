import { appendFileSync } from 'node:fs'
import type { QualificationCounters, WorkCounters } from './work-counters'

/** Read from the tab layout and from the shell boundary. */
export type TabCounters = { tabsOpened: number; shellsStarted: number }

export type RecoveryObservation = {
  /** The request being followed, such as `one-off worker` or `owner answer`. */
  request: string
  /** The kind of place that owns the work. */
  owner: string
  /** Where the loss happened, or `none` for a control. */
  exit: string
  lost: 'host' | 'worker' | 'reply' | 'lease' | 'none'
  /** What a person finds afterwards, in a few words. */
  outcome: string
  counters: Partial<WorkCounters & TabCounters>
}

export type QualificationObservation = {
  request: 'reviewed issue pipeline'
  owner: string
  /** What happened to the start, in a few words. */
  scenario: string
  /** The route and version the picker called to start, or null when it called none. */
  startRoute: string | null
  /** Left off where a case changes which routes or plugins the host has. */
  build?: {
    headSha: string | null
    checkedOutSha: string
    plugins: Record<string, { version: string; workerSha256: string }>
    routes: Record<string, string>
  }
  counts: WorkCounters & QualificationCounters
}

/** Appends one row to the file CI uploads. A local run without the variable writes nothing. */
export function recordObservation(
  observation: RecoveryObservation | QualificationObservation
): void {
  const path = process.env.QUIRKY_RECOVERY_REPORT
  if (path) {
    appendFileSync(path, `${JSON.stringify(observation)}\n`)
  }
}
