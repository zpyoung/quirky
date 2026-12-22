import { beforeEach, describe, expect, it, vi } from 'vitest'

const execLocal = vi.fn()

vi.mock('../ipc/preflight-command-exec', () => ({
  execLocalPreflightCommandOrThrow: (command: string, args: string[]) =>
    execLocal(command, args) as Promise<{ stdout: string; stderr: string }>,
  shellQuote: (value: string) => `'${value.replace(/'/g, "'\\''")}'`
}))

const { buildLocalClaudeAskGateHost } = await import('./claude-ask-suppression-local-host')

beforeEach(() => {
  execLocal.mockReset().mockResolvedValue({ stdout: '1.2.0', stderr: '' })
})

describe('buildLocalClaudeAskGateHost', () => {
  it('probes the native PATH on a posix host', async () => {
    const host = buildLocalClaudeAskGateHost({})

    expect(host).toMatchObject({ kind: 'local', shell: 'posix' })
    await expect(host.probe(['claude', '--version'])).resolves.toBe('1.2.0')
    expect(execLocal).toHaveBeenCalledWith('claude', ['--version'])
  })

  it('carries the command override so the gate probes the binary the launch will run', () => {
    const host = buildLocalClaudeAskGateHost({ agentCmdOverrides: { claude: '  npx claude  ' } })

    expect(host.commandOverride).toBe('npx claude')
  })

  it('ignores an empty command override rather than probing an empty command', () => {
    expect(
      buildLocalClaudeAskGateHost({ agentCmdOverrides: { claude: '   ' } })
    ).not.toHaveProperty('commandOverride')
  })
})
