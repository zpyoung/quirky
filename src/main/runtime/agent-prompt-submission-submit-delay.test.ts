import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildAgentPromptPasteBytes,
  getAgentPromptSubmitDelayMs,
  getTerminalPasteIngestMs
} from '../../shared/agent-prompt-injection'
import { QuirkyRuntimeService } from './quirky-runtime'
import { makeStore } from './runtime-rpc-worktree-store-fixtures'

const WORKTREE_PATH = '/tmp/worktree-a'
const PTY_ID = 'pty-prompt'
vi.mock('../git/worktree', () => ({
  listWorktrees: vi.fn().mockResolvedValue([
    {
      path: '/tmp/worktree-a',
      head: 'abc',
      branch: 'feature/prompt-verification',
      isBare: false,
      isMainWorktree: false
    }
  ]),
  listWorktreesStrict: vi.fn().mockResolvedValue([
    {
      path: '/tmp/worktree-a',
      head: 'abc',
      branch: 'feature/prompt-verification',
      isBare: false,
      isMainWorktree: false
    }
  ])
}))

// Why: 'aider' is not a settlement agent, so submission takes the open-loop delay under test.
async function createPromptRuntime(): Promise<{
  runtime: QuirkyRuntimeService
  handle: string
  writes: string[]
  submitTimes: number[]
}> {
  const runtime = new QuirkyRuntimeService(makeStore() as never)
  const writes: string[] = []
  const submitTimes: number[] = []
  const startedAt = Date.now()
  runtime.setPtyController({
    spawn: vi.fn().mockResolvedValue({ id: PTY_ID }),
    write: (_ptyId, data) => {
      writes.push(data)
      if (data === '\r') {
        submitTimes.push(Date.now() - startedAt)
      }
      return true
    },
    kill: () => true,
    getForegroundProcess: async () => null
  })
  const terminal = await runtime.createTerminal(`path:${WORKTREE_PATH}`, {
    launchAgent: 'aider'
  })
  return { runtime, handle: terminal.handle, writes, submitTimes }
}

// Why 12 KB: one chunk, so the write loop costs no clock.
const HOST_PROBE_PROMPT = 'p'.repeat(12_000)

function countSubmits(writes: readonly string[]): number {
  return writes.filter((data) => data === '\r').length
}

function submitDelayFor(prompt: string): number {
  return getAgentPromptSubmitDelayMs(Buffer.byteLength(buildAgentPromptPasteBytes(prompt), 'utf8'))
}

describe('agent prompt submit delay', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('waits the settle window plus ingest time before Enter', async () => {
    vi.useFakeTimers()
    const { runtime, handle, writes } = await createPromptRuntime()
    const delayMs = submitDelayFor(HOST_PROBE_PROMPT)
    const submission = runtime.sendTerminalAgentPrompt(handle, HOST_PROBE_PROMPT, {
      inputKind: 'driving'
    })
    const stalled = expect(submission).rejects.toThrow('agent_prompt_stalled')

    await vi.advanceTimersByTimeAsync(delayMs - 1)
    expect(countSubmits(writes)).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(countSubmits(writes)).toBe(1)

    await vi.runAllTimersAsync()
    await stalled
  })
})

describe('agent prompt render gate', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  /** Claude/Codex take the closed-loop gate; the paste-end write emits the show-cursor
   *  marker and then goes silent, which is what an agent that repaints mid-ingest looks like. */
  async function createSettlementRuntime(
    // `noiseUntilMs` keeps the pane emitting inside every quiet window, so the gate can only
    // end on its hard cap -- which is what the cap's arithmetic has to be measured against.
    agentOutput: { markerDelayMs?: number; noiseUntilMs?: number } = {}
  ): Promise<{
    runtime: QuirkyRuntimeService
    handle: string
    writes: string[]
    submitTimes: number[]
  }> {
    const markerDelayMs = agentOutput.markerDelayMs ?? 100
    const runtime = new QuirkyRuntimeService(makeStore() as never)
    const writes: string[] = []
    const submitTimes: number[] = []
    const startedAt = Date.now()
    runtime.setPtyController({
      spawn: vi.fn().mockResolvedValue({ id: PTY_ID }),
      write: (_ptyId, data) => {
        writes.push(data)
        if (data === '\r') {
          submitTimes.push(Date.now() - startedAt)
        }
        if (data.includes('\x1b[201~')) {
          setTimeout(() => runtime.onPtyData(PTY_ID, '\x1b[?25h', Date.now()), markerDelayMs)
          for (let at = markerDelayMs + 500; at <= (agentOutput.noiseUntilMs ?? 0); at += 500) {
            setTimeout(() => runtime.onPtyData(PTY_ID, '.', Date.now()), at)
          }
        }
        return true
      },
      kill: () => true,
      getForegroundProcess: async () => null
    })
    const terminal = await runtime.createTerminal(`path:${WORKTREE_PATH}`, {
      launchAgent: 'claude'
    })
    return { runtime, handle: terminal.handle, writes, submitTimes }
  }

  it('caps a never-quiet pane at one ingest window past the render timeout', async () => {
    vi.useFakeTimers()
    const prompt = 'y'.repeat(8_000_000)
    const ingestMs = getTerminalPasteIngestMs(
      Buffer.byteLength(buildAgentPromptPasteBytes(prompt), 'utf8')
    )
    // The marker lands mid-ingest, which re-arms the cap; the ingest term must not be charged
    // a second time from that later moment.
    const { runtime, handle, writes, submitTimes } = await createSettlementRuntime({
      markerDelayMs: ingestMs - 1_000,
      noiseUntilMs: ingestMs + 20_000
    })
    const submission = runtime.sendTerminalAgentPrompt(handle, prompt, { inputKind: 'driving' })
    const stalled = expect(submission).rejects.toThrow('agent_prompt_stalled')

    await vi.advanceTimersByTimeAsync(ingestMs + 8_000 - 1)
    expect(countSubmits(writes)).toBe(0)

    await vi.runAllTimersAsync()
    expect(submitTimes).toHaveLength(1)
    expect(submitTimes[0]).toBeGreaterThanOrEqual(ingestMs + 8_000)
    expect(submitTimes[0]).toBeLessThan(ingestMs + 8_500)
    await stalled
  })
})

describe('plain terminal send suffix delay', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('scales the Enter that follows plain text with the payload the host must ingest', async () => {
    vi.useFakeTimers()
    const { runtime, handle, writes, submitTimes } = await createPromptRuntime()
    const text = 'z'.repeat(8_000_000)
    const ingestMs = getTerminalPasteIngestMs(Buffer.byteLength(text, 'utf8'))
    const send = runtime.sendTerminal(handle, { text, enter: true }, { inputKind: 'driving' })

    // Same hazard as the agent-prompt path: a flat 500 ms wrote Enter mid-paste here.
    await vi.advanceTimersByTimeAsync(ingestMs)
    expect(countSubmits(writes)).toBe(0)

    await vi.runAllTimersAsync()
    await send
    expect(submitTimes).toHaveLength(1)
    expect(submitTimes[0]).toBeGreaterThan(ingestMs)
  })

  it('abandons the scaled suffix wait when the request is aborted', async () => {
    vi.useFakeTimers()
    const controller = new AbortController()
    const { runtime, handle, writes } = await createPromptRuntime()
    const send = runtime.sendTerminal(
      handle,
      { text: 'z'.repeat(320_000), enter: true },
      { inputKind: 'driving', signal: controller.signal }
    )
    const rejected = expect(send).rejects.toThrow('request_aborted')

    await vi.advanceTimersByTimeAsync(100)
    controller.abort()
    await vi.runAllTimersAsync()

    await rejected
    expect(countSubmits(writes)).toBe(0)
  })
})
