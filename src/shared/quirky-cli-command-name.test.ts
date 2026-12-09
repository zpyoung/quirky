import { describe, expect, it } from 'vitest'
import { installFakeAppEnvironment } from '../../config/scripts/vitest-host-ports-setup'
import { getTuiAgentLaunchCommand, TUI_AGENT_CONFIG } from './tui-agent-config'

const agentTeams = TUI_AGENT_CONFIG['claude-agent-teams']

describe('Claude Agent Teams launch name on the launching host', () => {
  it('uses plain quirky on a headless Linux server, whose PATH has no quirky-ide (#33920)', () => {
    installFakeAppEnvironment({ getCliLauncherPath: () => '/home/u/.quirky/cli/bin/quirky' })
    expect(getTuiAgentLaunchCommand(agentTeams, 'linux')).toBe('quirky claude-teams')
  })

  it('keeps the quirky-ide rename on a Linux desktop', () => {
    installFakeAppEnvironment({ getCliLauncherPath: undefined })
    expect(getTuiAgentLaunchCommand(agentTeams, 'linux')).toBe('quirky-ide claude-teams')
  })

  it('keeps the quirky-ide rename for WSL under a Windows server', () => {
    installFakeAppEnvironment({
      getCliLauncherPath: () => 'C:\\Users\\u\\.quirky\\cli\\bin\\quirky.exe'
    })
    expect(getTuiAgentLaunchCommand(agentTeams, 'linux')).toBe('quirky-ide claude-teams')
  })
})
