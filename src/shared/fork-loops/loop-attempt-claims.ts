import { stripAnsiEscapeSequences } from '../ansi-escape-sequences'
import { redactLoopAttemptText, type LoopAttemptClaims } from './loop-attempt'
import { agentOutputLines } from './loop-markers'

const CLAIM_LINE = /^LOOP_(APPROACH|HYPOTHESIS):\s*(\S.*)$/

/** Gives each redraw of a line, which starts after a bare carriage return, a line of its own. */
function splitRedraws(text: string): string {
  return stripAnsiEscapeSequences(text).replaceAll('\r', '\n')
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
  return claimsIn(agentOutputLines(splitRedraws(output), undefined))
}

/** Reads claims from a raw terminal tail, skipping the echo of the prompt that was sent. */
export function parseAgentTailClaims(
  tail: string,
  sentPrompt: string | undefined
): LoopAttemptClaims {
  return claimsIn(agentOutputLines(splitRedraws(tail), splitRedraws(sentPrompt ?? '')))
}
