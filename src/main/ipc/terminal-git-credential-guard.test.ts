import { describe, expect, it } from 'vitest'
import {
  applyTerminalGitCredentialPromptGuard,
  TERMINAL_GIT_CREDENTIAL_GUARD_POLICY_ENV
} from '../../shared/terminal-git-credential-guard'

function expectGuarded(env: Record<string, string>): void {
  expect(env.GIT_TERMINAL_PROMPT).toBe('0')
  expect(env.GCM_INTERACTIVE).toBe('never')
  expect(env.GIT_CONFIG_COUNT).toBeUndefined()
}

describe('applyTerminalGitCredentialPromptGuard', () => {
  it.each(['darwin', 'linux'] as const)('guards a delayed agent on %s', (platform) => {
    const env: Record<string, string> = {}
    expect(
      applyTerminalGitCredentialPromptGuard(env, { launchCommand: 'sleep 30 && claude', platform })
    ).toBe(true)
    expectGuarded(env)
  })

  it('guards an agent terminal on every platform', () => {
    for (const platform of ['darwin', 'linux'] as const) {
      const env: Record<string, string> = { PATH: '/usr/bin' }

      expect(
        applyTerminalGitCredentialPromptGuard(env, {
          launchCommand: 'claude',
          platform
        })
      ).toBe(true)
      expectGuarded(env)
    }
  })

  it('guards a headless one-shot agent launch', () => {
    const env: Record<string, string> = { PATH: '/usr/bin' }

    expect(
      applyTerminalGitCredentialPromptGuard(env, {
        launchCommand: 'claude -p "fix the tests"',
        platform: 'darwin'
      })
    ).toBe(true)
    expectGuarded(env)
  })

  it('guards a trusted agent whose wrapped command is not recognizable', () => {
    const env: Record<string, string> = { PATH: '/usr/bin' }

    expect(
      applyTerminalGitCredentialPromptGuard(env, {
        launchCommand: 'cd /repo && custom-agent-wrapper',
        isUnattended: true,
        platform: 'linux'
      })
    ).toBe(true)
    expectGuarded(env)
  })

  it('leaves ordinary user terminals unchanged on every platform', () => {
    for (const platform of ['darwin', 'linux'] as const) {
      const original = {
        PATH: '/usr/bin',
        GIT_TERMINAL_PROMPT: '1',
        GCM_INTERACTIVE: 'auto',
        GIT_ASKPASS: '/usr/local/bin/user-askpass'
      }
      const env = { ...original }

      expect(
        applyTerminalGitCredentialPromptGuard(env, {
          launchCommand: '/bin/zsh',
          platform
        })
      ).toBe(false)
      expect(env).toEqual(original)
    }
  })

  it('does not treat a generic Quirky CLI command as an agent', () => {
    const env: Record<string, string> = { PATH: '/usr/bin' }

    expect(
      applyTerminalGitCredentialPromptGuard(env, {
        launchCommand: 'quirky status',
        platform: 'linux'
      })
    ).toBe(false)
    expect(env).toEqual({ PATH: '/usr/bin' })
  })

  it('guards explicitly marked automation and consumes its internal marker', () => {
    const env: Record<string, string> = {
      PATH: '/usr/bin',
      [TERMINAL_GIT_CREDENTIAL_GUARD_POLICY_ENV]: 'guard'
    }

    expect(
      applyTerminalGitCredentialPromptGuard(env, {
        launchCommand: '/bin/zsh',
        platform: 'linux'
      })
    ).toBe(true)
    expectGuarded(env)
    expect(env[TERMINAL_GIT_CREDENTIAL_GUARD_POLICY_ENV]).toBeUndefined()
  })

  it('preserves caller askpass and indexed config when appending the guard', () => {
    const env: Record<string, string> = {
      GIT_ASKPASS: '/usr/local/bin/user-askpass',
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'http.proxy',
      GIT_CONFIG_VALUE_0: 'http://proxy.invalid'
    }

    applyTerminalGitCredentialPromptGuard(env, {
      launchCommand: 'claude',
      platform: 'linux'
    })

    expect(env.GIT_ASKPASS).toBe('/usr/local/bin/user-askpass')
    expect(env.GIT_CONFIG_COUNT).toBe('1')
    expect(env.GIT_CONFIG_KEY_0).toBe('http.proxy')
    expect(env.GIT_CONFIG_VALUE_0).toBe('http://proxy.invalid')
    expect(env.GIT_CONFIG_KEY_1).toBeUndefined()
  })

  it('forwards only the guard decision and scalars to a detached host', () => {
    const env: Record<string, string> = {
      PATH: '/usr/bin',
      GIT_ASKPASS: '/usr/local/bin/user-askpass',
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'core.quotePath',
      GIT_CONFIG_VALUE_0: 'false'
    }

    expect(
      applyTerminalGitCredentialPromptGuard(env, {
        launchCommand: 'claude',
        platform: 'linux',
        deferGitConfigGuardToHost: true
      })
    ).toBe(true)

    expect(env.GIT_TERMINAL_PROMPT).toBe('0')
    expect(env.GCM_INTERACTIVE).toBe('never')
    expect(env.GIT_ASKPASS).toBe('/usr/local/bin/user-askpass')
    expect(env.SSH_ASKPASS).toBeUndefined()
    expect(env.GIT_CONFIG_COUNT).toBe('1')
    expect(env.GIT_CONFIG_KEY_0).toBe('core.quotePath')
    expect(env.GIT_CONFIG_KEY_1).toBeUndefined()
    expect(env[TERMINAL_GIT_CREDENTIAL_GUARD_POLICY_ENV]).toBe('guard')
  })
})
