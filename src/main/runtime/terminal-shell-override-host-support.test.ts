import { describe, expect, it } from 'vitest'
import { terminalShellOverrideRefusal } from './terminal-shell-override-host-support'

const WORKSPACE = { cwd: '/repo', workspacePath: '/repo' }

describe('terminalShellOverrideRefusal', () => {
  it('stays out of the way when no shell was requested', () => {
    for (const platform of ['darwin', 'linux'] as const) {
      expect(
        terminalShellOverrideRefusal({
          shellOverride: undefined,
          connectionId: 'ssh-1',
          platform,
          ...WORKSPACE
        })
      ).toBeNull()
    }
  })

  // Both of these hosts would otherwise spawn their default shell and report success.
  it('refuses when the spawn happens over SSH', () => {
    expect(
      terminalShellOverrideRefusal({
        shellOverride: 'cmd.exe',
        connectionId: 'ssh-1',
        platform: 'linux',
        ...WORKSPACE
      })?.message
    ).toContain('over SSH')
  })

  it.each(['darwin', 'linux'] as const)('refuses a shell pick on a %s host', (platform) => {
    expect(
      terminalShellOverrideRefusal({
        shellOverride: 'cmd.exe',
        connectionId: null,
        platform,
        ...WORKSPACE
      })?.message
    ).toContain(`this execution host is ${platform}`)
  })
})
