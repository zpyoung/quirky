import { describe, expect, it } from 'vitest'
import {
  AGENT_PROMPT_BRACKETED_PASTE_END,
  AGENT_PROMPT_BRACKETED_PASTE_START,
  buildAgentPromptPasteBytes,
  agentPromptSubmitJoinsPasteFrame,
  agentPromptTakesLeadLine,
  getAgentPromptSubmitDelayMs,
  getMaxTerminalPasteBytesForIngestMs,
  getTerminalPasteIngestMs,
  iterateAgentPromptPasteChunks,
  resolveAgentPromptSubmitDelayForAgent,
  sanitizeAgentPromptText
} from './agent-prompt-injection'

const BEGIN = AGENT_PROMPT_BRACKETED_PASTE_START
const END = AGENT_PROMPT_BRACKETED_PASTE_END

describe('agent prompt injection bytes', () => {
  it('joins submit only for OMP', () => {
    expect(agentPromptSubmitJoinsPasteFrame('omp')).toBe(true)
    expect(agentPromptSubmitJoinsPasteFrame('claude')).toBe(false)
    expect(agentPromptSubmitJoinsPasteFrame('codex')).toBe(false)
    expect(agentPromptSubmitJoinsPasteFrame(undefined)).toBe(false)
  })

  it('always bracket-pastes prompts so agent TUIs treat newlines as content', () => {
    expect(buildAgentPromptPasteBytes('line one\nline two')).toBe(
      `${BEGIN}line one\nline two${END}`
    )
  })

  it('types the lead line only for Claude agents and unidentified ones', () => {
    expect(agentPromptTakesLeadLine('claude')).toBe(true)
    expect(agentPromptTakesLeadLine('claude-agent-teams')).toBe(true)
    expect(agentPromptTakesLeadLine(null)).toBe(true)
    expect(agentPromptTakesLeadLine('codex')).toBe(false)
    expect(agentPromptTakesLeadLine('opencode')).toBe(false)
  })

  it('types the lead line ahead of the paste frame on one line', () => {
    expect(buildAgentPromptPasteBytes('brief', 'Please\r\nfollow\x03\x1b[201~\x7f')).toBe(
      `Please follow [201~  ${BEGIN}brief${END}`
    )
    expect(buildAgentPromptPasteBytes('brief', '')).toBe(`${BEGIN}brief${END}`)
  })

  it('keeps generic prompt behavior for recognition-only agents', () => {
    expect(agentPromptTakesLeadLine('dsb')).toBe(agentPromptTakesLeadLine(undefined))
    expect(agentPromptSubmitJoinsPasteFrame('dsb')).toBe(false)
    expect(resolveAgentPromptSubmitDelayForAgent('first\nsecond', 'dsb')).toBe(
      resolveAgentPromptSubmitDelayForAgent('first\nsecond', undefined)
    )
  })

  it('keeps submit separate from the paste frame', () => {
    expect(buildAgentPromptPasteBytes('hello')).not.toContain('\r')
  })

  it('costs a common-sized prompt far less than a flat 1_500 ms delay', () => {
    expect(getAgentPromptSubmitDelayMs(2_000)).toBeLessThan(700)
    expect(getAgentPromptSubmitDelayMs(8_000)).toBeLessThan(700)
  })

  it('scales without a cap all the way to the terminal input ceiling', () => {
    const ceilingBytes = 16 * 1024 * 1024
    // Even a fast host outruns a flat 500 ms at the ceiling.
    expect(getAgentPromptSubmitDelayMs(ceilingBytes)).toBeGreaterThan(4_000)
  })

  it('charges nothing measurable for a real prompt', () => {
    expect(getTerminalPasteIngestMs(8_000)).toBeLessThanOrEqual(2)
    expect(getTerminalPasteIngestMs(0)).toBe(0)
    expect(getTerminalPasteIngestMs(Number.NaN)).toBe(0)
    expect(getTerminalPasteIngestMs(-5)).toBe(0)
  })

  it('grows monotonically with payload size', () => {
    expect(getAgentPromptSubmitDelayMs(400_000)).toBeGreaterThan(
      getAgentPromptSubmitDelayMs(40_000)
    )
  })

  it('adds per-line settle time for antigravity multiline prompts', () => {
    const short = resolveAgentPromptSubmitDelayForAgent('one line', 'antigravity')
    const long = resolveAgentPromptSubmitDelayForAgent(
      `${'Filler line\n'.repeat(100)}AGY_LONG_OK`,
      'antigravity'
    )
    expect(long - short).toBeGreaterThanOrEqual(100 * 45)
    expect(resolveAgentPromptSubmitDelayForAgent('one line', 'aider')).toBe(short - 45)
  })

  it('inverts the host ingest budget without crossing it', () => {
    const bytes = getMaxTerminalPasteBytesForIngestMs(20_000)
    expect(getTerminalPasteIngestMs(bytes)).toBe(20_000)
    expect(getTerminalPasteIngestMs(bytes + 1)).toBe(20_001)
  })

  it('sanitizes embedded escape bytes before framing', () => {
    const bytes = buildAgentPromptPasteBytes('before\x1b[201~after\x1b')
    expect(bytes).toBe(`${BEGIN}before<ESC>[201~after<ESC>${END}`)
    expect(bytes.slice(BEGIN.length, -END.length)).not.toContain('\x1b')
  })

  it('exposes the sanitizer for tests and diagnostics', () => {
    expect(sanitizeAgentPromptText('a\x1bb')).toBe('a<ESC>b')
  })

  it('chunks without changing the reconstructed paste frame', () => {
    const prompt = `header\n${'abc123'.repeat(200)}`
    const chunks = [...iterateAgentPromptPasteChunks(prompt, 31)]
    expect(chunks.length).toBeGreaterThan(1)
    expect(chunks.join('')).toBe(buildAgentPromptPasteBytes(prompt))
    expect(chunks.join('')).toContain(`${BEGIN}header\n`)
    expect(chunks.join('')).toContain(END)
  })
})
