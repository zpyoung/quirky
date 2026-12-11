import { describe, expect, it, vi } from 'vitest'
import { readTerminalAgentSession } from './agent-terminal-session-query'

const id = `pty_agent_${'a'.repeat(64)}`

function runtimeFixture() {
  let current: string | null = id
  const target = { handle: 'term_agent', worktreeId: 'workspace' }
  const output = {
    handle: target.handle,
    status: 'running' as const,
    tail: ['answer'],
    truncated: false,
    nextCursor: null
  }
  const runtime = {
    resolveTerminalAgentSession: (sessionId: string) => (sessionId === current ? target : null),
    matchesTerminalAgentSession: (handle: string, sessionId: string) =>
      handle === target.handle && sessionId === current,
    showTerminal: vi.fn(),
    readTerminal: vi.fn().mockResolvedValue(output)
  }
  return {
    runtime,
    output,
    replace: () => {
      current = `pty_agent_${'b'.repeat(64)}`
    }
  }
}

describe('terminal agent session reads', () => {
  it('returns bounded terminal output with an explicit source, not chat history', async () => {
    const fixture = runtimeFixture()
    expect(await readTerminalAgentSession({ id, read: { cursor: 2, limit: 5 } }, fixture)).toEqual({
      sessionId: id,
      source: 'terminal-output',
      output: fixture.output
    })
  })

  it('withholds output if the same pane starts another agent while the read is pending', async () => {
    const fixture = runtimeFixture()
    fixture.runtime.readTerminal.mockImplementationOnce(async () => {
      fixture.replace()
      return fixture.output
    })
    await expect(readTerminalAgentSession({ id, read: {} }, fixture)).rejects.toMatchObject({
      code: 'agent_unavailable'
    })
    fixture.runtime.readTerminal.mockClear()
    await expect(readTerminalAgentSession({ id, read: {} }, fixture)).rejects.toMatchObject({
      code: 'agent_unavailable'
    })
    expect(fixture.runtime.readTerminal).not.toHaveBeenCalled()
  })
})
