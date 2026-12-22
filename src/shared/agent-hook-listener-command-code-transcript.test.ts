import { beforeEach, describe, expect, it, vi } from 'vitest'
import { statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  hookPane,
  SCRIPT_ENVELOPE,
  toJsonl,
  trackTempDirs,
  writeJsonl
} from './agent-hook-listener-test-harness'

const message = (role: string, text: string) => ({ role, content: [{ type: 'text', text }] })
const user = (text: string) => message('user', text)
const assistant = (text: string) => message('assistant', text)
const preTool = (transcript_path: string) => ({
  hook_event_name: 'PreToolUse',
  transcript_path,
  tool_name: 'shell_command',
  tool_input: { command: 'pwd' }
})
const stop = (transcript_path?: string) => ({ hook_event_name: 'Stop', transcript_path })

/** Total bytes joined by `Buffer.concat` while `run` reads a transcript. */
function concatenatedBytesDuring<T>(run: () => T): { result: T; bytes: number } {
  const originalConcat = Buffer.concat
  let bytes = 0
  Buffer.concat = ((list: readonly Uint8Array[], totalLength?: number) => {
    const joined = originalConcat(list as Uint8Array[], totalLength)
    bytes += joined.length
    return joined
  }) as typeof Buffer.concat
  try {
    return { result: run(), bytes }
  } finally {
    Buffer.concat = originalConcat
  }
}

describe('shared agent-hook-listener', () => {
  const newDir = trackTempDirs('quirky-command-code-')
  const transcriptPathIn = () => join(newDir(), 'transcript.jsonl')
  const transcript = (records: unknown[]) => writeJsonl(transcriptPathIn(), records)
  let pane: ReturnType<typeof hookPane>

  beforeEach(() => {
    pane = hookPane('command-code')
  })

  const send = (payload: Record<string, unknown>) => pane.post(payload, SCRIPT_ENVELOPE)
  const onFreshPane = (payload: Record<string, unknown>) =>
    hookPane('command-code').post({ hook_event_name: 'PreToolUse', ...payload })
  const promptFrom = (transcriptPath: string) => send(preTool(transcriptPath))?.payload.prompt

  it('normalizes Command Code hooks and reads turn text from the transcript', () => {
    const transcriptPath = transcript([
      user('Run pwd and report it'),
      {
        role: 'assistant',
        content: [
          { type: 'reasoning', text: 'Need to run pwd.' },
          { type: 'text', text: 'The output is /tmp/project.' }
        ]
      }
    ])

    const tool = send(preTool(transcriptPath))
    expect(tool?.payload).toMatchObject({
      state: 'working',
      prompt: 'Run pwd and report it',
      agentType: 'command-code',
      toolName: 'shell_command',
      toolInput: 'pwd'
    })
    expect(tool?.hasExplicitPrompt).toBe(true)
    expect(tool?.promptInteractionKey).toMatch(/^command-code-transcript-[a-f0-9]{12}-/)

    expect(onFreshPane({ prompt: 'Direct command prompt' })?.hasExplicitPrompt).toBe(true)

    const directPromptWithTranscript = onFreshPane({
      prompt: 'Run pwd and report it',
      transcript_path: transcriptPath
    })
    expect(directPromptWithTranscript?.hasExplicitPrompt).toBe(true)
    expect(directPromptWithTranscript?.promptInteractionKey).toBe(tool?.promptInteractionKey)

    expect(onFreshPane({ message: 'Preparing tool call' })?.hasExplicitPrompt).toBe(false)

    const done = send(stop(transcriptPath))
    expect(done?.payload).toMatchObject({
      state: 'done',
      prompt: 'Run pwd and report it',
      agentType: 'command-code',
      lastAssistantMessage: 'The output is /tmp/project.'
    })
    expect(done?.promptInteractionKey).toBe(tool?.promptInteractionKey)

    const cachedOnly = send(stop())
    expect(cachedOnly?.payload.prompt).toBe('Run pwd and report it')
    expect(cachedOnly?.hasExplicitPrompt).toBe(false)
  })

  it('reads newline-heavy Command Code transcripts without line-array splitting', () => {
    const filler = Array.from({ length: 6_000 }, (_value, index) =>
      message(index % 2 === 0 ? 'assistant' : 'user', `filler ${index}`)
    )
    const transcriptPath = transcript([
      ...filler,
      user('large transcript prompt'),
      assistant('large transcript answer')
    ])
    const splitSpy = vi.spyOn(String.prototype, 'split')

    const tool = send(preTool(transcriptPath))
    const done = send(stop(transcriptPath))

    expect(tool?.payload.prompt).toBe('large transcript prompt')
    expect(done?.payload.lastAssistantMessage).toBe('large transcript answer')
    const usedLineArraySplit = splitSpy.mock.calls.some(
      ([separator]) => typeof separator === 'string' && separator === '\n'
    )
    expect(usedLineArraySplit).toBe(false)
  })

  // The shared backward reader (readLastTextFromTranscriptOnce) stitches a line spanning many read
  // blocks. Re-joining the carry per block copies O(line^2); the chunk list defers to one join.
  it('reads the last assistant message behind an oversized line without quadratic copying', () => {
    const lineBytes = 2 * 1024 * 1024
    const transcriptPath = transcript([
      assistant('answer behind a huge line'),
      user('x'.repeat(lineBytes))
    ])
    const claude = hookPane('claude')

    const { result: done, bytes } = concatenatedBytesDuring(() =>
      claude.post(stop(transcriptPath), SCRIPT_ENVELOPE)
    )

    expect(done?.payload.lastAssistantMessage).toBe('answer behind a huge line')
    // Linear copies once (~lineBytes); the quadratic form copied many times that.
    expect(bytes).toBeLessThan(lineBytes * 4)
  })

  // Why these: the prompt read scans backward from EOF and stops at the first user line, so the
  // cases that can break are a prompt spanning a chunk boundary, a later prompt that must win over
  // an earlier one, and the byte offset in interactionKey, which the old forward pass computed
  // absolutely.
  it('reads a Command Code prompt that straddles the backward-scan chunk boundary', () => {
    const promptLine = JSON.stringify(user('straddling prompt'))
    // Place the prompt so it spans the 64 KiB read boundary counted back from
    // EOF: the scan must stitch the two reads together to see the whole line.
    const chunkBytes = 64 * 1024
    const bytesAfterPrompt = chunkBytes - Math.floor(Buffer.byteLength(promptLine) / 2)
    const padded = (char: string, length: number) =>
      Array.from({ length }, (_value, index) => assistant(`${char.repeat(180)}${index}`))
    let tailText = toJsonl(padded('t', 271))
    const padBytes = bytesAfterPrompt - Buffer.byteLength(tailText)
    expect(padBytes).toBeGreaterThan(0)
    tailText = `${'x'.repeat(padBytes - 1)}\n${tailText}`
    expect(Buffer.byteLength(tailText)).toBe(bytesAfterPrompt)
    const transcriptPath = transcriptPathIn()
    writeFileSync(transcriptPath, `${toJsonl(padded('h', 200))}${promptLine}\n${tailText}`)

    expect(promptFrom(transcriptPath)).toBe('straddling prompt')
  })

  // A single tool result spanning many 64 KiB read blocks. Re-joining the accumulated carry per
  // block copies O(line^2) bytes; the chunk list defers to one join, so total copied bytes stay
  // proportional to the line.
  it('reads a prompt behind one oversized line without quadratic carry copying', () => {
    const lineBytes = 2 * 1024 * 1024
    const transcriptPath = transcript([
      user('prompt behind a huge tool result'),
      assistant('x'.repeat(lineBytes))
    ])

    const { result: prompt, bytes } = concatenatedBytesDuring(() => promptFrom(transcriptPath))

    expect(prompt).toBe('prompt behind a huge tool result')
    // Linear copies once (~lineBytes). The quadratic form copied ~16x that at
    // this size and grows with the square, so 4x separates them decisively.
    expect(bytes).toBeLessThan(lineBytes * 4)
  })

  // A prompt longer than one 64 KiB block: the scan sees consecutive blocks with no newline at all
  // and must stitch them before parsing.
  it('reads a Command Code prompt line that spans several read blocks', () => {
    const transcriptPath = transcript([
      assistant('earlier'),
      user(`pasted prompt ${'W'.repeat(150 * 1024)}`),
      assistant('tail')
    ])

    expect(promptFrom(transcriptPath)?.startsWith('pasted prompt WWW')).toBe(true)
  })

  it('ignores a Command Code prompt older than the transcript scan cap', () => {
    // The only user line sits beyond the 4 MB cap, so the bounded scan must not
    // reach it — dropping the cap would restore the unbounded read this avoids.
    const filler = assistant('f'.repeat(64 * 1024))
    const transcriptPath = transcript([
      user('ancient prompt'),
      ...Array.from({ length: 80 }, () => filler)
    ])
    expect(statSync(transcriptPath).size).toBeGreaterThan(4 * 1024 * 1024)

    expect(promptFrom(transcriptPath) ?? '').toBe('')
  })

  it('resolves the last Command Code prompt, not an earlier one', () => {
    const transcriptPath = transcript([
      user('first ask'),
      assistant('first answer'),
      user('second ask'),
      assistant('second answer')
    ])

    expect(promptFrom(transcriptPath)).toBe('second ask')
  })

  it('keys the Command Code interaction by the absolute prompt line offset', () => {
    // Why past one chunk: the offset is absolute over the whole file, so the
    // prompt must sit beyond a single backward-scan read for a chunk-relative
    // offset to be distinguishable from the correct one.
    const filler = Array.from({ length: 900 }, (_value, index) =>
      assistant(`${'f'.repeat(200)}${index}`)
    )
    const transcriptPath = transcript([...filler, user('same text'), assistant('a')])
    const promptOffset = Buffer.byteLength(toJsonl(filler))
    expect(promptOffset).toBeGreaterThan(64 * 1024)

    const key = send(preTool(transcriptPath))?.promptInteractionKey

    // The offset segment must be the prompt line's real position in the file;
    // a chunk-relative value would make two turns collide across reads.
    // Key shape: command-code-transcript-<pathHash>-<offset>-<textHash>.
    expect(key?.split('-')[4]).toBe(String(promptOffset))
  })
})
