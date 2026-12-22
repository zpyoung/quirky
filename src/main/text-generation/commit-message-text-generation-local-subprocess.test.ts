import { spawn } from 'node:child_process'
import type * as ChildProcess from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { generateCommitMessageFromContext } from './commit-message-text-generation'
import { spawnedAgentArgv } from './commit-message-text-generation-test-harness'

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof ChildProcess>()
  return {
    ...actual,
    spawn: vi.fn(actual.spawn)
  }
})

const spawnMock = vi.mocked(spawn)

// The supervised stop with the Codex home lock (generation: timeout, cancel, output limit;
// discovery: timeout, output limit) is in source-control-local-process.test.ts.
afterEach(() => {
  vi.unstubAllEnvs()
})

beforeEach(() => {
  // The host's own agent installs must not answer a bare agent name.
  vi.stubEnv('PATH', '')
  spawnMock.mockClear()
})

describe('generateCommitMessageFromContext', () => {
  it('passes prepared provider environment to local agent subprocesses', async () => {
    const listeners = new Map<string, (value: unknown) => void>()
    const child = {
      pid: 123,
      kill: vi.fn(),
      stdout: { on: vi.fn((event, callback) => listeners.set(`stdout:${event}`, callback)) },
      stderr: { on: vi.fn((event, callback) => listeners.set(`stderr:${event}`, callback)) },
      stdin: { end: vi.fn() },
      on: vi.fn((event, callback) => listeners.set(event, callback))
    }
    spawnMock.mockReturnValue(child as never)

    const pending = generateCommitMessageFromContext(
      {
        branch: 'main',
        stagedSummary: 'M\tREADME.md',
        stagedPatch: '+hello'
      },
      {
        agentId: 'custom',
        model: '',
        customAgentCommand: 'quirky-test-agent-nope'
      },
      {
        kind: 'local',
        cwd: '/repo',
        env: { ...process.env, CODEX_HOME: '/managed/codex-home' }
      }
    )

    listeners.get('stdout:data')?.(Buffer.from('Add README note\n'))
    listeners.get('close')?.(0)

    await expect(pending).resolves.toMatchObject({
      success: true,
      message: 'Add README note'
    })
    expect(spawnedAgentArgv(spawnMock.mock.calls[0]!)).toEqual(['quirky-test-agent-nope'])
    expect(spawnMock.mock.calls[0]![2]).toMatchObject({
      env: expect.objectContaining({ CODEX_HOME: '/managed/codex-home' })
    })
  })
})
