import type { CheckOutcome, LoopConfig } from './loop-types'

export const PREVIOUS_CHECK_TAIL_LINES = 40

const KEEP_NOTES =
  'Keep progress notes in the notes file so the next iteration can pick up where you left off.'

// No line may start with a marker name: the agent's echo of this text must never parse as a marker.
export const LOOP_PREAMBLE = [
  'You are running inside an automated loop. Each iteration you receive the same task again.',
  KEEP_NOTES,
  'When the whole task is finished, print the word LOOP_DONE on a line by itself.',
  'If you cannot continue, print LOOP_BLOCKED followed by a colon and the reason, on one line.',
  'If you need a human decision, print LOOP_DECIDE followed by a colon and the question, on one line.',
  'Never print those words on their own line for any other reason.'
].join('\n')

/** Without `notesPath` the worker isn't told about the notes file, to read or to write. */
export function loopPreamble(notesPath: string | null): string {
  return notesPath === null
    ? LOOP_PREAMBLE.replace(`${KEEP_NOTES}\n`, '')
    : `${LOOP_PREAMBLE}\nNotes file: ${notesPath}`
}

export type ComposeIterationPromptArgs = {
  loop: LoopConfig
  iteration: number
  maxIterations: number | null
  previousCheck: CheckOutcome | null
  /** What the host last verified about an adaptive loop's objective, for the worker to act on. */
  objectiveStatus?: string[]
  steerNotes: string[]
  /** Cited evidence about the code, for a loop that asked for it. */
  codePaths?: string
  body: string
  notesPath: string
  includePreamble: boolean
}

export function lastLines(text: string, count: number): string {
  return text.trimEnd().split('\n').slice(-count).join('\n')
}

export function iterationHeader(iteration: number, maxIterations: number | null): string {
  return maxIterations === null
    ? `This is iteration ${iteration}.`
    : `This is iteration ${iteration} of ${maxIterations}.`
}

/** The end of what a failed check printed, or null when there is no failure to report. */
export function failedCheckOutput(check: CheckOutcome | null): string | null {
  return check && check.ran && !check.pass
    ? lastLines(
        [check.stdoutTail, check.stderrTail].filter(Boolean).join('\n'),
        PREVIOUS_CHECK_TAIL_LINES
      )
    : null
}

/**
 * Builds the text sent to the agent for one iteration: optional preamble, an
 * iteration header (with the last 40 lines of a failed previous check), steer
 * notes, code evidence, then the loop body. Callers decide which steer notes to pass so each
 * is consumed by exactly one sent iteration.
 */
export function composeIterationPrompt(args: ComposeIterationPromptArgs): string {
  const sections: string[] = []
  if (args.includePreamble) {
    sections.push(loopPreamble(args.notesPath))
  }

  const headerLines = [iterationHeader(args.iteration, args.maxIterations)]
  const failure = failedCheckOutput(args.previousCheck)
  if (failure !== null) {
    headerLines.push('The previous check failed. Its last output:', failure)
  }
  headerLines.push(...(args.objectiveStatus ?? []))
  sections.push(headerLines.join('\n'))

  if (args.steerNotes.length > 0) {
    sections.push(
      [
        'Notes from the user for this iteration:',
        ...args.steerNotes.map((note) => `- ${note}`)
      ].join('\n')
    )
  }

  if (args.codePaths) {
    sections.push(args.codePaths)
  }

  sections.push(args.body)
  return sections.join('\n\n')
}
