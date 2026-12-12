import { describe, expect, it, vi } from 'vitest'
import { QUIRKY_SESSION_ADDRESS_PREFIX } from '../../../../shared/quirky-session-address'
import { resolveAgentSendTarget } from './agent-send-target'

const id = `pty_agent_${'a'.repeat(64)}`

function runtimeFixture(live: boolean) {
  return {
    resolveTerminalAgentSession: vi.fn((sessionId: string) =>
      live && sessionId === id ? { handle: 'term_live', worktreeId: 'workspace' } : null
    ),
    openAgentSessionRecordStore: vi.fn(),
    getExistingOrchestrationDb: vi.fn()
  }
}

describe('agent send target for a terminal session address', () => {
  it('resolves a live terminal agent without opening any chat inventory', async () => {
    const runtime = runtimeFixture(true)
    const expected = {
      kind: 'terminal',
      quirkySessionId: id,
      handle: 'term_live',
      worktreeId: 'workspace'
    }
    expect(await resolveAgentSendTarget(runtime as never, id)).toEqual(expected)
    expect(
      await resolveAgentSendTarget(runtime as never, `${QUIRKY_SESSION_ADDRESS_PREFIX}${id}`)
    ).toEqual(expected)
    expect(runtime.openAgentSessionRecordStore).not.toHaveBeenCalled()
  })

  it('refuses an address the host cannot prove is live, without falling back to another session', async () => {
    const runtime = runtimeFixture(false)
    await expect(resolveAgentSendTarget(runtime as never, id)).rejects.toMatchObject({
      code: 'agent_unavailable'
    })
    expect(runtime.openAgentSessionRecordStore).not.toHaveBeenCalled()
  })

  it('refuses a raw terminal handle instead of treating it as a session', async () => {
    const runtime = runtimeFixture(true)
    await expect(resolveAgentSendTarget(runtime as never, 'term_live')).rejects.toMatchObject({
      code: 'agent_terminal_handle'
    })
    expect(runtime.resolveTerminalAgentSession).not.toHaveBeenCalled()
  })
})
