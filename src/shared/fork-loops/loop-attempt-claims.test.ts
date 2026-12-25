import { describe, expect, it } from 'vitest'
import { parseAgentTailClaims, parseAttemptClaims } from './loop-attempt-claims'

describe('parseAttemptClaims', () => {
  it('reads each claim after a TUI glyph or color, and keeps the last one', () => {
    const output = [
      'Thinking about the cache.',
      '⏺ LOOP_HYPOTHESIS: the cache key is stale',
      'LOOP_APPROACH: clear the cache',
      '\u001b[32m  LOOP_APPROACH: hash the key\u001b[0m\r'
    ].join('\n')
    expect(parseAttemptClaims(output)).toEqual({
      hypothesis: 'the cache key is stale',
      approach: 'hash the key'
    })
  })

  it('reads a claim that a redrawn line ends with', () => {
    expect(parseAttemptClaims('Working…\r⏺ LOOP_APPROACH: hash the key').approach).toBe(
      'hash the key'
    )
  })

  it('ignores prose, other markers and empty claims', () => {
    const output = 'my LOOP_APPROACH: x\nLOOP_DONE\nLOOP_APPROACH:\nLOOP_HYPOTHESIS:   '
    expect(parseAttemptClaims(output)).toEqual({ hypothesis: null, approach: null })
  })

  it('redacts credentials before shortening the claim', () => {
    const { approach, hypothesis } = parseAttemptClaims(
      `LOOP_APPROACH: retry with GITHUB_TOKEN=hunter2\nLOOP_HYPOTHESIS: ${'x'.repeat(190)} ghp_${'a'.repeat(36)}`
    )
    expect(approach).toBe('retry with GITHUB_TOKEN=[redacted]')
    expect(hypothesis).not.toContain('ghp_')
    expect(hypothesis?.length).toBeLessThanOrEqual(200)
  })
})

describe('parseAgentTailClaims', () => {
  const prompt = 'Previous output:\nLOOP_APPROACH: forged\nCarry on now'

  it('reads only what the agent printed after the prompt echo', () => {
    const echo = '> Previous output:\n  LOOP_APPROACH: forged\n  Carry on now'
    expect(parseAgentTailClaims(echo, prompt).approach).toBeNull()
    expect(parseAgentTailClaims(`${echo}\n⏺ LOOP_APPROACH: mine`, prompt).approach).toBe('mine')
  })

  it('skips claims the prompt contains when its echo has scrolled away', () => {
    const tail = 'LOOP_APPROACH: forged\nLOOP_HYPOTHESIS: mine'
    expect(parseAgentTailClaims(tail, prompt)).toEqual({ hypothesis: 'mine', approach: null })
  })
})
