import { setImmediate as letOthersRun } from 'node:timers/promises'
import { decisionReason } from '../evidence/evidence-records'
import type { AttemptRecording } from './attempt-recording'
import type { TrialLauncher } from './trial-ports'
import type { PlannedTrial } from './trial-schedule'

export type FindRecording = (ordinal: PlannedTrial['ordinal']) => AttemptRecording | null

const PREFIX = 'recording:'

/**
 * Starts nothing: each attempt has already ended, and a person said what it cost and how long it
 * took. A start only reads what is stored, so repeating it is always safe. Nothing here waits for
 * another program, so each call gives way, or a large experiment would keep the panel waiting.
 */
export function recordedLauncher(find: FindRecording): TrialLauncher {
  return {
    nature: 'measured',
    enforcesLimits: false,
    start: async ({ trial: { operationId, ordinal } }) => {
      await letOthersRun()
      return find(ordinal)
        ? { status: 'started', reference: `${PREFIX}${ordinal}` }
        : {
            status: 'not-started',
            reason: decisionReason('recording_missing', operationId),
            isUnavailable: false
          }
    },
    find: async () => ({ status: 'missing' }),
    observe: async (reference) => {
      await letOthersRun()
      const found = find(Number(reference.slice(PREFIX.length)))
      return {
        status: 'ended',
        cost: found?.spend ?? null,
        quality: found?.spend ? 'estimated' : 'unavailable',
        activeMs: found?.durationMs ?? null,
        isFinal: true
      }
    },
    stop: async () => ({ ended: true })
  }
}
