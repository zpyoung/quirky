import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { PRECHECK_ABORTED_ERROR, runAutomationPrecheck } from './loop-precheck-runner'

const { getConnection } = vi.hoisted(() => ({ getConnection: vi.fn() }))

vi.mock('../ssh/targets/ssh-target-registry', () => ({
  getSshConnectionManager: () => ({ getConnection })
}))

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function waitUntil(predicate: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) {
      return true
    }
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  return predicate()
}

describe.skipIf(process.platform === 'win32')('runAutomationPrecheck abort', () => {
  it('kills the spawned process tree when the signal aborts', async () => {
    const controller = new AbortController()
    const pending = runAutomationPrecheck({
      precheck: { command: 'echo $$ && exec sleep 30', timeoutSeconds: 120 },
      target: { type: 'local', cwd: process.cwd() },
      signal: controller.signal
    })

    await new Promise((resolve) => setTimeout(resolve, 300))
    controller.abort()
    const result = await pending

    const pid = Number(result.stdout.trim())
    expect(Number.isInteger(pid)).toBe(true)
    expect(result.error).toBe(PRECHECK_ABORTED_ERROR)
    expect(result.exitCode).toBeNull()
    expect(await waitUntil(() => !isAlive(pid), 3000)).toBe(true)
  })

  it('does not spawn when the signal is already aborted', async () => {
    const controller = new AbortController()
    controller.abort()

    const result = await runAutomationPrecheck({
      precheck: { command: 'echo ran', timeoutSeconds: 5 },
      target: { type: 'local', cwd: process.cwd() },
      signal: controller.signal
    })

    expect(result.error).toBe(PRECHECK_ABORTED_ERROR)
    expect(result.stdout).toBe('')
  })

  it('runs to completion when the signal never aborts', async () => {
    const result = await runAutomationPrecheck({
      precheck: { command: 'echo ok', timeoutSeconds: 5 },
      target: { type: 'local', cwd: process.cwd() },
      signal: new AbortController().signal
    })

    expect(result).toMatchObject({ exitCode: 0, error: null, stdout: 'ok\n' })
  })
})

describe('runAutomationPrecheck over SSH', () => {
  it('runs the check with stdin closed', async () => {
    const execWithClosedStdin = vi.fn(async () => {
      const channel = Object.assign(new EventEmitter(), { stderr: new EventEmitter() })
      setImmediate(() => channel.emit('close', 0))
      return channel
    })
    getConnection.mockReturnValue({
      getState: () => ({ status: 'connected' }),
      execWithClosedStdin
    })

    const result = await runAutomationPrecheck({
      precheck: { command: 'cat', timeoutSeconds: 5 },
      target: { type: 'ssh', cwd: '/repo', connectionId: 'ssh-1' }
    })

    expect(execWithClosedStdin).toHaveBeenCalledWith("cd '/repo' && cat")
    expect(result).toMatchObject({ exitCode: 0, error: null })
  })
})
