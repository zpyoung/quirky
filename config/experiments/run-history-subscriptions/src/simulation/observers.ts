import { PROJECT_A, PROJECT_B, SELECTED_RUN } from '../workload/run-history-workload.ts'
import type { ObserverRequest } from '../arms/subscription-arm.ts'
import type { LinkProfile } from './observer-link.ts'

export type ObserverDefinition = ObserverRequest & {
  profile: LinkProfile
  /** Whose latency a decision reads. Faulted and slow observers are reported on their own. */
  audience: 'desktop' | 'phone' | 'slow' | 'faulted'
}

const DESKTOP: LinkProfile = { roundTripMs: 1, downlinkBytesPerMs: 50_000, readDelayMs: 0 }
/** 1.5 Mbit/s down with a 150 ms round trip. */
const PHONE: LinkProfile = { roundTripMs: 150, downlinkBytesPerMs: 187.5, readDelayMs: 0 }
const SLOW_READER: LinkProfile = { ...DESKTOP, readDelayMs: 400 }

/** Every desktop window belongs to one owner. Each phone is a device of its own. */
const DESKTOP_OWNER: ObserverRequest['caller'] = { kind: 'desktop', subject: 'owner' }
const pairedDevice = (subject: string): ObserverRequest['caller'] => ({
  kind: 'paired-device',
  subject
})

const observer = (
  observerId: string,
  profile: LinkProfile,
  audience: ObserverDefinition['audience'],
  caller = DESKTOP_OWNER,
  projectKey: typeof PROJECT_A | typeof PROJECT_B = PROJECT_A
): ObserverDefinition => ({
  observerId,
  projectKey,
  selectedRunId: SELECTED_RUN[projectKey],
  caller,
  profile,
  audience
})

/** The three desktops inspect the same run. */
export const OBSERVERS: ObserverDefinition[] = [
  observer('desktop-1', DESKTOP, 'desktop'),
  observer('desktop-2', DESKTOP, 'desktop'),
  observer('desktop-3', DESKTOP, 'desktop'),
  observer('slow-reader', SLOW_READER, 'slow'),
  observer('phone', PHONE, 'phone', pairedDevice('phone')),
  observer('phone-resuming', PHONE, 'faulted', pairedDevice('phone-resuming')),
  observer('phone-expired', PHONE, 'faulted', pairedDevice('phone-expired')),
  observer('revoked', DESKTOP, 'faulted', pairedDevice('revoked')),
  observer('tenant-b-desktop', DESKTOP, 'faulted', DESKTOP_OWNER, PROJECT_B)
]
