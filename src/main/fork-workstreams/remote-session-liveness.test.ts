import { describe, expect, it, vi } from 'vitest'
import {
  createTerminalSessionObserver,
  interruptRemoteSession,
  rememberRemoteSession
} from './remote-session-liveness'

function peerRuntime(
  respond: (method: string, params: unknown) => Promise<unknown> | unknown = () => ({})
) {
  const call = vi.fn(async (_env: string, method: string, params: unknown) =>
    respond(method, params)
  )
  const runtime = {
    resolveOrchestrationWorkerServer: (environmentId: string) => ({ environmentId }),
    callOrchestrationWorkerServer: call
  }
  return { runtime, call }
}

const status = (isRunningAgent: boolean, agentStatus: string | null) => ({
  agentStatus: { handle: 'term_r1', isRunningAgent, status: agentStatus }
})
const BINDING = { sessionId: 'term_r1', hostId: 'runtime:env-1' }

describe('remote terminal sessions', () => {
  it('reads a running agent as alive and working', async () => {
    const { runtime } = peerRuntime(() => status(true, 'working'))
    const observer = createTerminalSessionObserver(runtime)

    expect(await observer.observeRemote(BINDING)).toMatchObject({ alive: true, status: 'working' })
  })

  it('reads a terminal the peer no longer has as ended', async () => {
    const { runtime } = peerRuntime(() => {
      throw new Error('terminal_not_found')
    })
    const observer = createTerminalSessionObserver(runtime)

    expect(await observer.observeRemote(BINDING)).toMatchObject({ alive: false })
  })

  it('reads an unreachable peer as alive so the task is not audited', async () => {
    const { runtime } = peerRuntime(() => {
      throw new Error('request timed out')
    })
    const observer = createTerminalSessionObserver(runtime)

    expect(await observer.observeRemote(BINDING)).toMatchObject({ alive: true })
    expect(await observer.isRemoteSessionAlive('term_r1')).toBe(true)
  })

  it('reads an exited agent as ended once it has been seen running', async () => {
    let running = true
    const { runtime } = peerRuntime(() => status(running, null))
    let clock = 0
    const observer = createTerminalSessionObserver(runtime, () => clock)
    expect(await observer.observeRemote(BINDING)).toMatchObject({ alive: true })

    running = false
    clock += 10_000

    expect(await observer.observeRemote(BINDING)).toMatchObject({ alive: false })
  })

  it('waits out the startup grace before reading a never-seen agent as ended', async () => {
    const { runtime } = peerRuntime(() => status(false, null))
    let clock = 0
    const observer = createTerminalSessionObserver(runtime, () => clock)

    expect(await observer.observeRemote(BINDING)).toMatchObject({ alive: true })
    clock += 61_000

    expect(await observer.observeRemote(BINDING)).toMatchObject({ alive: false })
  })

  it('reports a finished turn once an idle agent has been seen working', async () => {
    let state: string = 'working'
    const { runtime } = peerRuntime(() => status(true, state))
    let clock = 0
    const observer = createTerminalSessionObserver(runtime, () => clock)
    expect(await observer.observeRemote(BINDING)).toMatchObject({ hasCompletedTurn: false })

    state = 'idle'
    clock += 10_000

    expect(await observer.observeRemote(BINDING)).toMatchObject({
      status: 'idle',
      hasCompletedTurn: true
    })
  })

  it('asks the peer at most once per tick for one session', async () => {
    const { runtime, call } = peerRuntime(() => status(true, 'working'))
    const observer = createTerminalSessionObserver(runtime)

    await observer.observeRemote(BINDING)
    await observer.isRemoteSessionAlive('term_r1')

    expect(call).toHaveBeenCalledTimes(1)
  })

  it('leaves a local session to the local reader', async () => {
    const { runtime, call } = peerRuntime()
    const observer = createTerminalSessionObserver(runtime)

    expect(await observer.observeRemote({ sessionId: 'term_local', hostId: 'local' })).toBeNull()
    expect(await observer.isRemoteSessionAlive('term_local')).toBeNull()
    expect(call).not.toHaveBeenCalled()
  })

  it('interrupts a remote agent through the peer and declines a local one', async () => {
    const { runtime, call } = peerRuntime()
    rememberRemoteSession('term_r2', 'env-2')

    expect(await interruptRemoteSession(runtime, 'term_r2')).toBe(true)
    expect(call).toHaveBeenCalledWith(
      'env-2',
      'terminal.send',
      { terminal: 'term_r2', text: '', enter: false, interrupt: true },
      expect.any(Number),
      undefined,
      expect.anything()
    )
    expect(await interruptRemoteSession(runtime, 'term_local')).toBe(false)
  })
})
