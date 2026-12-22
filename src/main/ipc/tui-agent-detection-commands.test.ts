import { describe, expect, it } from 'vitest'
import {
  getTuiAgentDetectionProbeCommands,
  KNOWN_TUI_AGENT_DETECTION_COMMANDS,
  resolveDetectedTuiAgentIds
} from '../../shared/tui-agent-detection-commands'

describe('tui agent detection commands', () => {
  it('detects modern and legacy Qoder once', () => {
    const commands = KNOWN_TUI_AGENT_DETECTION_COMMANDS.filter((command) => command.id === 'qoder')
    for (const found of [
      new Set(['qoder']),
      new Set(['qodercli']),
      new Set(['qoder', 'qodercli'])
    ]) {
      expect(resolveDetectedTuiAgentIds(commands, found)).toEqual(['qoder'])
    }
    expect(resolveDetectedTuiAgentIds(commands, new Set(['qoder-unrelated']))).toEqual([])
  })

  it('requires Claude before reporting Claude Agent Teams', () => {
    const commands = KNOWN_TUI_AGENT_DETECTION_COMMANDS.filter(
      (command) => command.id === 'claude-agent-teams'
    )

    expect(commands).toEqual([
      {
        id: 'claude-agent-teams',
        cmd: 'quirky',
        requiredCommands: ['claude']
      },
      {
        id: 'claude-agent-teams',
        cmd: 'quirky-dev',
        requiredCommands: ['claude']
      },
      {
        id: 'claude-agent-teams',
        cmd: 'quirky-ide',
        requiredCommands: ['claude']
      }
    ])
    expect(getTuiAgentDetectionProbeCommands(commands)).toEqual([
      'quirky',
      'claude',
      'quirky-dev',
      'quirky-ide'
    ])
    expect(resolveDetectedTuiAgentIds(commands, new Set(['quirky']))).toEqual([])
    expect(resolveDetectedTuiAgentIds(commands, new Set(['quirky', 'claude']))).toEqual([
      'claude-agent-teams'
    ])
  })
})
