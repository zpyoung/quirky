import type { TrajectoryToolErrorClass } from '@quirky/plugin-sdk/harness-bridge'
import type { Known, TrajectoryOutcome } from '@quirky/plugin-sdk/trajectory'
import { list, member, text } from './pi-event-values'

export type PiToolEnding = {
  outcome: Known<TrajectoryOutcome>
  errorClass?: TrajectoryToolErrorClass
}

// Pi reports a failed call as text only, so its fixed phrases are read here and go no further.
const FAILURES: [RegExp, TrajectoryToolErrorClass][] = [
  [/^Validation failed for tool /, 'invalid_input'],
  [/\bCommand timed out after \d+ seconds?\b/, 'timeout'],
  [/\bCommand exited with code \d+\b/, 'nonzero_exit'],
  [/\b(?:ENOENT|ENOTDIR)\b/, 'not_found'],
  [/\b(?:EACCES|EPERM)\b/, 'permission_denied']
]
const PHRASE_CHARACTERS = 2048

/** Pi puts its phrase at the start, or after a command's output. */
function reportedText(result: unknown): string {
  const blocks = list(member(result, 'content')).flatMap(
    (block) => text(member(block, 'text')) ?? []
  )
  const [first = '', last = ''] = [blocks[0], blocks.at(-1)]
  return `${first.slice(0, PHRASE_CHARACTERS)}\n${last.slice(-PHRASE_CHARACTERS)}`
}

export function piToolEnding(
  event: { isError: boolean; result?: unknown; durationMs?: number },
  { registered, cancelled }: { registered: boolean; cancelled: boolean }
): PiToolEnding {
  if (!event.isError) {
    return { outcome: 'success' }
  }
  if (cancelled) {
    return { outcome: 'cancellation', errorClass: 'cancelled' }
  }
  if (!registered) {
    return { outcome: 'failure', errorClass: 'unknown_tool' }
  }
  const said = reportedText(event.result)
  const known = FAILURES.find(([phrase]) => phrase.test(said))?.[1]
  if (known === 'timeout') {
    return { outcome: 'timeout', errorClass: 'timeout' }
  }
  // Pi times every call it runs. One it never ran, and didn't refuse itself, was blocked.
  const blocked = known !== 'invalid_input' && event.durationMs === undefined
  return { outcome: 'failure', errorClass: blocked ? 'blocked' : (known ?? 'other') }
}
