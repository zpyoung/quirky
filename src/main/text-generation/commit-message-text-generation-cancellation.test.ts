import { spawn } from 'node:child_process'
import type * as ChildProcess from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { generateCommitMessageFromContext } from './commit-message-text-generation'
import { withPlatform } from './commit-message-text-generation-test-harness'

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
  it('fails clearly before spawning when a jcode argv prompt exceeds the Linux single-argument cap', async () => {
    await withPlatform('linux', async () => {
      const pending = generateCommitMessageFromContext(
        {
          branch: 'main',
          stagedSummary: 'M\tREADME.md',
          // Why past 120 KiB: Linux fails on ONE argument over MAX_ARG_STRLEN.
          stagedPatch: `+${'x'.repeat(140_000)}`
        },
        { agentId: 'jcode', model: 'default' },
        { kind: 'local', cwd: '/repo', env: { ...process.env } }
      )

      await expect(pending).resolves.toMatchObject({
        success: false,
        error: expect.stringContaining('single command-line argument')
      })
      expect(spawnMock).not.toHaveBeenCalled()
    })
  })

  it('still spawns on Linux for a large prompt under the per-argument cap', async () => {
    await withPlatform('linux', async () => {
      // 40k chars is far under the Linux per-arg cap, so the guard must not have become a
      // lowest-common-denominator limit.
      await generateCommitMessageFromContext(
        {
          branch: 'main',
          stagedSummary: 'M\tREADME.md',
          stagedPatch: `+${'x'.repeat(40_000)}`
        },
        { agentId: 'jcode', model: 'default' },
        { kind: 'local', cwd: '/repo', env: { ...process.env } }
      )
      expect(spawnMock).toHaveBeenCalled()
    })
  })
})
