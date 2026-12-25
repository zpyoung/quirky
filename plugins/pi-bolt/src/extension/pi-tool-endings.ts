import type { TrajectoryToolErrorClass } from '@quirky/plugin-sdk/harness-bridge'
import type { Known, TrajectoryOutcome } from '@quirky/plugin-sdk/trajectory'
import { list, member, text } from './pi-event-values'

export type PiToolEnding = {
  outcome: Known<TrajectoryOutcome>
  errorClass?: TrajectoryToolErrorClass
}

// Pi reports a failed call as text only, so its fixed phrases are read here and go no further. A
// command's own output may hold the same words, so only the place Pi writes them in counts.
const NEVER_VALID = [
  /^(?:Validation failed|Invalid arguments) for tool "/,
  /^Tool call "[^"]*" was not executed: /
]
const LAST_LINE: [RegExp, TrajectoryToolErrorClass][] = [
  [/^Command exited with code -?\d+$/, 'nonzero_exit'],
  [/^Command timed out after [\d.]+ seconds?(?:\. The shell exited with code .*)?$/, 'timeout'],
  [/\bError code: (?:ENOENT|ENOTDIR)\.$/, 'not_found'],
  [/\bError code: (?:EACCES|EPERM)\.$/, 'permission_denied']
]
const FIRST_WORD: [RegExp, TrajectoryToolErrorClass][] = [
  [/^(?:ENOENT|ENOTDIR): /, 'not_found'],
  [/^(?:EACCES|EPERM): /, 'permission_denied']
]
const PHRASE_CHARACTERS = 2048

function failureOf(result: unknown, ran: boolean): TrajectoryToolErrorClass {
  const blocks = list(member(result, 'content')).flatMap(
    (block) => text(member(block, 'text')) ?? []
  )
  const start = (blocks[0] ?? '').slice(0, PHRASE_CHARACTERS)
  if (!ran) {
    return NEVER_VALID.some((phrase) => phrase.test(start)) ? 'invalid_input' : 'blocked'
  }
  const last = (blocks.at(-1) ?? '').slice(-PHRASE_CHARACTERS).split('\n').at(-1) ?? ''
  const found =
    LAST_LINE.find(([phrase]) => phrase.test(last)) ??
    FIRST_WORD.find(([phrase]) => phrase.test(start))
  return found?.[1] ?? 'other'
}

export function piToolEnding(
  event: { isError: boolean; result?: unknown; durationMs?: number },
  { registered, cancelled }: { registered: boolean; cancelled: boolean }
): PiToolEnding {
  if (!event.isError) {
    return { outcome: 'success' }
  }
  if (cancelled) {
    // Pi times every call it runs, so one without a time never began.
    const outcome = event.durationMs === undefined ? 'cancellation' : 'interruption'
    return { outcome, errorClass: 'cancelled' }
  }
  if (!registered) {
    return { outcome: 'failure', errorClass: 'unknown_tool' }
  }
  // One it never ran, and didn't refuse itself, was blocked.
  const errorClass = failureOf(event.result, event.durationMs !== undefined)
  return { outcome: errorClass === 'timeout' ? 'timeout' : 'failure', errorClass }
}
