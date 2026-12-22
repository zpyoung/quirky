import { describe, expect, it } from 'vitest'
import { buildSetupRunnerCommand } from './setup-runner-command'

describe('buildSetupRunnerCommand', () => {
  it('runs the runner script with bash', () => {
    expect(buildSetupRunnerCommand('/repo/.git/worktrees/feature/quirky/setup-runner.sh')).toBe(
      'bash /repo/.git/worktrees/feature/quirky/setup-runner.sh'
    )
  })

  it('quotes a path with shell metacharacters', () => {
    expect(buildSetupRunnerCommand('/repo/a&b/.git/quirky/setup-runner.sh')).toBe(
      "bash '/repo/a&b/.git/quirky/setup-runner.sh'"
    )
  })

  it('keeps a backslash, which is a legal filename character', () => {
    expect(buildSetupRunnerCommand('/repo/a\\c/setup-runner.sh')).toBe(
      "bash '/repo/a\\c/setup-runner.sh'"
    )
  })
})
