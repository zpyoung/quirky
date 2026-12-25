import { stripAnsiEscapeSequences } from '../ansi-escape-sequences'
import { redactLoopAttemptText, type LoopAttemptClaims } from './loop-attempt'

const CLAIM_LINE = /^LOOP_(APPROACH|HYPOTHESIS):\s*(\S.*)$/
const LEADING_NON_WORD = /^[^\p{L}\p{N}_]+/u

function outputLines(text: string): string[] {
  return stripAnsiEscapeSequences(text)
    .split(/[\r\n]+/)
    .map((line) => line.replace(LEADING_NON_WORD, '').trimEnd())
}

function claimsIn(lines: readonly string[]): LoopAttemptClaims {
  const claims: LoopAttemptClaims = { hypothesis: null, approach: null }
  for (const line of lines) {
    const match = CLAIM_LINE.exec(line)
    if (match) {
      claims[match[1] === 'APPROACH' ? 'approach' : 'hypothesis'] = redactLoopAttemptText(
        match[2] ?? null
      )
    }
  }
  return claims
}

/**
 * Reads the approach and hypothesis an agent stated, one per line; the last of each wins.
 * Callers must pass only agent output, never the prompt or the agent's thinking.
 */
export function parseAttemptClaims(output: string): LoopAttemptClaims {
  return claimsIn(outputLines(output))
}

/** Reads claims from a raw terminal tail, skipping the echo of the prompt that was sent. */
export function parseAgentTailClaims(
  tail: string,
  sentPrompt: string | undefined
): LoopAttemptClaims {
  const lines = outputLines(tail)
  const promptLines = outputLines(sentPrompt ?? '').filter((line) => line !== '')
  const lastPromptLine = promptLines.at(-1)
  if (!lastPromptLine) {
    return claimsIn(lines)
  }
  const echoEnd = lines.findLastIndex((line) => line.includes(lastPromptLine))
  return claimsIn(
    echoEnd === -1
      ? lines.filter((line) => !promptLines.some((promptLine) => promptLine.startsWith(line)))
      : lines.slice(echoEnd + 1)
  )
}
