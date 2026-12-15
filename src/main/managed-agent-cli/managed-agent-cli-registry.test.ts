import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  appendManagedAgentDirsToChildPath,
  managedAgentCli,
  managedClaudeLaunchEnv,
  orUseManagedAgentCopy,
  rememberManagedAgentRelease
} from './managed-agent-cli-registry'

afterEach(() => {
  vi.restoreAllMocks()
  rememberManagedAgentRelease('claude', null)
  rememberManagedAgentRelease('codex', null)
})

describe('managed agent CLI copies', () => {
  it.each(['claude', 'codex'] as const)(
    'offers a native %s download on Apple silicon only',
    (agent) => {
      vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
      const arch = vi.spyOn(process, 'arch', 'get').mockReturnValue('x64')

      expect(managedAgentCli(agent).available()).toBe(false)
      arch.mockReturnValue('arm64')
      expect(managedAgentCli(agent).available()).toBe(true)
    }
  )

  it('keeps the user own install and falls back to the managed copy only for a bare name', () => {
    rememberManagedAgentRelease('claude', '/data/agent-runtimes/claude/2.1.0')
    expect(orUseManagedAgentCopy('claude', '/usr/local/bin/claude')).toBe('/usr/local/bin/claude')
    expect(orUseManagedAgentCopy('claude', 'claude')).toBe(
      '/data/agent-runtimes/claude/2.1.0/claude'
    )
    expect(orUseManagedAgentCopy('codex', 'codex')).toBe('codex')
  })

  it('puts managed folders last on a terminal PATH and records them for login shells', () => {
    rememberManagedAgentRelease('codex', '/data/agent-runtimes/codex/1.0.0')
    const env: Record<string, string> = { PATH: '/usr/bin:/bin' }
    appendManagedAgentDirsToChildPath(env)
    expect(env.PATH).toBe('/usr/bin:/bin:/data/agent-runtimes/codex/1.0.0/bin')
    expect(env.QUIRKY_MANAGED_AGENT_PATH).toBe('/data/agent-runtimes/codex/1.0.0/bin')
    rememberManagedAgentRelease('codex', null)
    appendManagedAgentDirsToChildPath(env)
    expect(env.QUIRKY_MANAGED_AGENT_PATH).toBeUndefined()
  })

  it('turns off Claude self-updates only for Quirky own copy', () => {
    rememberManagedAgentRelease('claude', '/data/agent-runtimes/claude/2.1.0')
    expect(managedClaudeLaunchEnv('/data/agent-runtimes/claude/2.1.0/claude')).toEqual({
      DISABLE_AUTOUPDATER: '1'
    })
    expect(managedClaudeLaunchEnv('/usr/local/bin/claude')).toEqual({})
    const env: Record<string, string> = { PATH: '/nonexistent-dir' }
    appendManagedAgentDirsToChildPath(env)
    expect(env.DISABLE_AUTOUPDATER).toBe('1')
  })
})
