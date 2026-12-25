import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Recording } from './review-plan'
import type { Reviewer } from './reviewer'
import { REPORT_FILE } from './reviewer-brief'

/** Replays reports from a file, so a comparison starts no agent and always ends the same. */
export function recordedReviewer(recordings: ReadonlyMap<number, Recording>): Reviewer {
  const find = (sessionId: string) => recordings.get(Number(sessionId.replace('recording-', '')))
  return {
    async start({ inputDigest, arm, repeat, directory }) {
      const found = [...recordings].find(
        ([, item]) => item.input === inputDigest && item.arm === arm.id && item.repeat === repeat
      )
      if (!found) {
        return { refused: 'no_recording' }
      }
      const [ordinal, { ended, report }] = found
      if (ended === 'answered') {
        const text = typeof report === 'string' ? report : JSON.stringify(report)
        await writeFile(join(directory, REPORT_FILE), text)
      }
      return { sessionId: `recording-${ordinal}`, problem: null, startedAt: null }
    },
    async poll(sessionId) {
      const found = find(sessionId)
      if (!found) {
        return { state: 'incomplete', reason: 'no_recording', durationMs: null }
      }
      const { ended, durationMs } = found
      return ended === 'answered'
        ? { state: 'ended', durationMs }
        : { state: 'incomplete', reason: 'timed_out', durationMs }
    },
    async stop(sessionId) {
      const { spend = null, tokens = null } = find(sessionId) ?? {}
      return { spend, tokens }
    }
  }
}
