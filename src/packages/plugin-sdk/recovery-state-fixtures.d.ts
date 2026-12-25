import type {
  RecoveryCommand,
  RecoveryRefusal,
  RecoveryState,
  RecoveryStateDraft
} from './recovery-state.js'

export const RECOVERY_STATE_DRAFTS: Record<'nothingWaiting' | 'waiting', RecoveryStateDraft>
/** The drafts as a host sends them. */
export const RECOVERY_STATE_FIXTURES: Record<'nothingWaiting' | 'waiting', RecoveryState>

/** Judge each command against `RECOVERY_STATE_FIXTURES.waiting`. */
export const RECOVERY_JUDGEMENT_FIXTURES: {
  name: string
  command: RecoveryCommand
  expected: { ok: true } | { ok: false; reason: RecoveryRefusal }
}[]
