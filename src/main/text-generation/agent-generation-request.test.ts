import { describe, expect, it } from 'vitest'
import { runGenerationRequest } from './agent-generation-request'
import type { CommitMessageGenerationTarget } from './source-control-text-generation-types'

// Mirrors the published CLIs' commander error for a flag they predate.
function preEffortClaude() {
  const calls: string[][] = []
  const target: CommitMessageGenerationTarget = {
    kind: 'remote',
    cwd: '/repo',
    missingBinaryLocation: 'remote host',
    execute: async (plan) => {
      calls.push(plan.args)
      return plan.args.includes('--effort')
        ? { stdout: '', stderr: "error: unknown option '--effort'", exitCode: 1, timedOut: false }
        : { stdout: 'Add probe.txt', stderr: '', exitCode: 0, timedOut: false }
    }
  }
  return { calls, target }
}

function generate(
  target: CommitMessageGenerationTarget,
  params: { thinkingLevel?: string; agentArgs?: string } = { thinkingLevel: 'low' }
) {
  return runGenerationRequest({
    params: { agentId: 'claude', model: 'sonnet', ...params },
    prompt: 'Write a commit message.',
    target,
    emptyResultName: 'commit message',
    operation: 'commit-message',
    spawnAgent: () => {
      throw new Error('remote targets never spawn locally')
    }
  })
}

describe('runGenerationRequest on Claude CLIs before --effort', () => {
  it('retries once without --effort', async () => {
    const cli = preEffortClaude()
    const result = await generate(cli.target)
    expect(result).toMatchObject({ success: true, rawOutput: 'Add probe.txt' })
    expect(cli.calls.map((args) => args.includes('--effort'))).toEqual([true, false])
  })

  it('does not retry when only the user passed --effort', async () => {
    const cli = preEffortClaude()
    const result = await generate(cli.target, { agentArgs: '--effort high' })
    expect(result).toMatchObject({
      success: false,
      error: expect.stringContaining("unknown option '--effort'")
    })
    expect(cli.calls).toHaveLength(1)
  })
})
