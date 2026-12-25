import { PROJECT_A, PROJECT_B, SELECTED_RUN } from '../workload/run-history-workload.ts'
import type { LinkProfile } from './observer-link.ts'

export type ObserverDefinition = {
  observerId: string
  projectKey: string
  selectedRunId: string
  profile: LinkProfile
  /** Whose latency a decision reads. Faulted and slow observers are reported on their own. */
  audience: 'desktop' | 'phone' | 'slow' | 'faulted'
}

const DESKTOP: LinkProfile = { roundTripMs: 1, downlinkBytesPerMs: 50_000, readDelayMs: 0 }
/** 1.5 Mbit/s down with a 150 ms round trip. */
const PHONE: LinkProfile = { roundTripMs: 150, downlinkBytesPerMs: 187.5, readDelayMs: 0 }
const SLOW_READER: LinkProfile = { ...DESKTOP, readDelayMs: 400 }

const observer = (
  observerId: string,
  profile: LinkProfile,
  audience: ObserverDefinition['audience'],
  projectKey: typeof PROJECT_A | typeof PROJECT_B = PROJECT_A
): ObserverDefinition => ({
  observerId,
  projectKey,
  selectedRunId: SELECTED_RUN[projectKey],
  profile,
  audience
})

/** The three desktops inspect the same run. */
export const OBSERVERS: ObserverDefinition[] = [
  observer('desktop-1', DESKTOP, 'desktop'),
  observer('desktop-2', DESKTOP, 'desktop'),
  observer('desktop-3', DESKTOP, 'desktop'),
  observer('slow-reader', SLOW_READER, 'slow'),
  observer('phone', PHONE, 'phone'),
  observer('phone-resuming', PHONE, 'faulted'),
  observer('phone-expired', PHONE, 'faulted'),
  observer('revoked', DESKTOP, 'faulted'),
  observer('tenant-b-desktop', DESKTOP, 'faulted', PROJECT_B)
]
