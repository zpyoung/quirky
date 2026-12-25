// Decides which tool output of a conversation can be shorter in a request, and what stands there
// instead. The same conversation always gives the same answer.

import { logCommand } from './log-command'
import { logExcerpt, type LogOutcome } from './log-excerpt'
import { amount, list, member, text } from './pi-event-values'

export const RECALL_TOOL = 'quirky_recall_output'
/** Below this an excerpt saves less than it costs to read the rest back. */
const LOG_CHARACTERS = 4_000
const READ_CHARACTERS = 1_200
/** An excerpt has to be this much smaller than the whole. */
const WORTHWHILE = 0.6
/** What the host keeps; a larger output could not be read back. */
const KEPT_CHARACTERS = 256 * 1024
const KEPT_LINE_CHARACTERS = 8_000

/** One result of Pi's own `bash` or `read` as Pi has it. */
export type PiOutput = {
  toolCallId: string
  tool: 'bash' | 'read'
  text: string
  failed: boolean
  command: string
  path: string | null
  /** The lines a read asked for. */
  offset: number
  limit: number | null
}

export type ShortenedOutput = PiOutput & {
  reason: 'log' | 'repeated' | 'superseded'
  /** The newest read of the same lines, for one that is superseded. */
  newer: PiOutput | null
}

/** A result Pi's own tools gave, or null for any other message. */
function outputOf(message: unknown, calls: ReadonlyMap<string, unknown>, workspace: string) {
  const toolCallId = text(member(message, 'toolCallId'))
  const tool = member(message, 'toolName')
  const [only, ...more] = list(member(message, 'content'))
  const shown = text(member(only, 'text'))
  if (toolCallId === undefined || shown === undefined || more.length > 0) {
    return null
  }
  if (tool !== 'bash' && tool !== 'read') {
    return null
  }
  const input = calls.get(toolCallId)
  const path = text(member(input, 'path'))
  return {
    toolCallId,
    tool,
    text: shown,
    failed: member(message, 'isError') !== false,
    command: text(member(input, 'command')) ?? '',
    path: path === undefined ? null : pathInWorkspace(path, workspace),
    offset: amount(member(input, 'offset')) ?? 1,
    limit: amount(member(input, 'limit')) ?? null
  } as const satisfies PiOutput
}

/** The same file has one name, however the model wrote it. */
export function pathInWorkspace(path: string, workspace: string): string {
  const inside = path.startsWith(`${workspace}/`) ? path.slice(workspace.length + 1) : path
  return inside.replace(/^(?:\.\/+)+/, '')
}

/** What Pi's own tools answered, in order. */
export function piOutputs(messages: readonly unknown[], workspace: string): PiOutput[] {
  const calls = new Map(
    messages
      .flatMap((message) => list(member(message, 'content')))
      .filter((block) => member(block, 'type') === 'toolCall')
      .map((block) => [String(member(block, 'id')), member(block, 'arguments')])
  )
  return messages.flatMap((message) =>
    member(message, 'role') === 'toolResult' ? (outputOf(message, calls, workspace) ?? []) : []
  )
}

/** What Pi says in place of lines a read left out. When the first alone is too long, that is all. */
const CUT_NOTICE = /(?:^|\n\n?)\[[^\n]*\blines?\b[^\n]*\]$/i

const isWholeFile = ({ offset, limit, text: shown }: PiOutput): boolean =>
  offset <= 1 && limit === null && !CUT_NOTICE.test(shown)

function linesShown({ text: shown }: PiOutput): number {
  const lines = shown.replace(CUT_NOTICE, '')
  return lines === '' ? 0 : lines.split('\n').length
}

const isSameRange = (one: PiOutput, other: PiOutput): boolean =>
  !one.failed &&
  !other.failed &&
  one.tool === 'read' &&
  other.tool === 'read' &&
  one.path === other.path &&
  one.offset === other.offset &&
  one.limit === other.limit

/** Whether `later` shows all of the file that `earlier` did. One Pi cut shorter doesn't. */
const covers = (later: PiOutput, earlier: PiOutput): boolean =>
  (isSameRange(later, earlier) &&
    (!CUT_NOTICE.test(later.text) || linesShown(later) >= linesShown(earlier))) ||
  (!later.failed && later.tool === 'read' && later.path === earlier.path && isWholeFile(later))

const isKeepable = ({ text: whole }: PiOutput): boolean =>
  whole.length <= KEPT_CHARACTERS &&
  whole.split('\n').every((line) => line.length <= KEPT_LINE_CHARACTERS)

function shortenedRead(outputs: readonly PiOutput[], at: number): ShortenedOutput | null {
  const output = outputs[at]
  if (!output || output.failed || output.path === null || output.text.length < READ_CHARACTERS) {
    return null
  }
  const newer = outputs.slice(at + 1).findLast((later) => covers(later, output)) ?? null
  if (newer !== null && newer.text !== output.text) {
    return { ...output, reason: 'superseded', newer }
  }
  const previous = outputs.slice(0, at).findLast((earlier) => isSameRange(output, earlier))
  return previous?.text === output.text ? { ...output, reason: 'repeated', newer: null } : null
}

/** What may be shorter, oldest first. A failed read and the newest text of a file never are. */
export function shortenedOutputs(outputs: readonly PiOutput[]): ShortenedOutput[] {
  return outputs.flatMap((output, at) => {
    if (!isKeepable(output)) {
      return []
    }
    if (output.tool === 'read') {
      return shortenedRead(outputs, at) ?? []
    }
    return output.text.length >= LOG_CHARACTERS && logCommand(output.command)
      ? [{ ...output, reason: 'log' as const, newer: null }]
      : []
  })
}

const counted = (lines: number): string => `${lines} ${lines === 1 ? 'line' : 'lines'}`

function outcomeOf({ failed, command }: PiOutput): LogOutcome {
  if (failed) {
    return 'failed'
  }
  return logCommand(command)?.tellsSuccess ? 'passed' : 'unknown'
}

function ending(outcome: LogOutcome, log: string): string {
  const printed = `printed ${counted(log.split('\n').length)}.`
  const code = /\nCommand exited with code (\d+)\s*$/.exec(log)?.[1]
  return {
    passed: `the command succeeded and ${printed}`,
    failed: `the command failed${code === undefined ? '' : ` with exit code ${code}`} and ${printed}`,
    unknown: `the command ${printed} The shell reported no failure, but this command can hide a step that failed, so go by what the steps say.`
  }[outcome]
}

/** What the request carries in place of the original, or null when that would save too little. */
export function shortenedText(
  output: ShortenedOutput,
  { operation, revision }: { operation: string; revision: string }
): string | null {
  const { path, text: whole, reason } = output
  const outcome = outcomeOf(output)
  const size = counted(whole.split('\n').length)
  const recall = `${RECALL_TOOL} with operation "${operation}"`
  const shortened = {
    log: () =>
      [
        `[Shortened: ${ending(outcome, whole)} The lines below are as they were; read the others with ${recall} and the lines you need.]`,
        logExcerpt(whole, outcome)
      ].join('\n'),
    repeated: () =>
      `[Left out: ${path} still had the same ${size} as when you last read these lines, earlier in this conversation (revision ${revision.slice(0, 12)}). ${recall} returns them too.]`,
    superseded: () =>
      `[Left out: an earlier read of ${path}, ${size}, revision ${revision.slice(0, 12)}. You read these lines again later in this conversation, and that text is the one to use. ${recall} returns this earlier one.]`
  }[reason]()
  return shortened.length <= whole.length * WORTHWHILE ? shortened : null
}
