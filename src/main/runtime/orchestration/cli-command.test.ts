import { describe, expect, it } from 'vitest'
import { resolveTerminalOrchestrationCliCommand } from './cli-command'

describe('resolveTerminalOrchestrationCliCommand', () => {
  it('preserves local and SSH bare-quirky commands', () => {
    expect(
      resolveTerminalOrchestrationCliCommand({
        connectionId: null,
        worktreeId: 'repo::/home/alice/repo'
      })
    ).toBe('quirky')
    expect(
      resolveTerminalOrchestrationCliCommand({
        connectionId: 'ssh-1',
        worktreeId: 'repo::/home/alice/repo'
      })
    ).toBe('quirky')
  })

  it('uses the runtime-provided command locally but never leaks it to SSH', () => {
    expect(
      resolveTerminalOrchestrationCliCommand({
        connectionId: null,
        worktreeId: 'repo::/repo',
        runtimeCliCommand: 'quirky-dev'
      })
    ).toBe('quirky-dev')
    expect(
      resolveTerminalOrchestrationCliCommand({
        connectionId: 'ssh-1',
        worktreeId: 'repo::/repo',
        runtimeCliCommand: 'quirky-dev'
      })
    ).toBe('quirky')
  })
})
