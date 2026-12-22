import { describe, expect, it } from 'vitest'
import {
  getTuiAgentDetectionProbeCommands,
  KNOWN_TUI_AGENT_DETECTION_COMMANDS,
  resolveDetectedTuiAgentIds
} from '../../shared/tui-agent-detection-commands'

describe('Freebuff detection', () => {
  it('detects Freebuff independently of Codebuff', () => {
    expect(getTuiAgentDetectionProbeCommands(KNOWN_TUI_AGENT_DETECTION_COMMANDS)).toContain(
      'freebuff'
    )
    expect(
      resolveDetectedTuiAgentIds(KNOWN_TUI_AGENT_DETECTION_COMMANDS, new Set(['freebuff']))
    ).toEqual(['freebuff'])
    expect(
      resolveDetectedTuiAgentIds(KNOWN_TUI_AGENT_DETECTION_COMMANDS, new Set(['codebuff']))
    ).toEqual(['codebuff'])
    expect(
      resolveDetectedTuiAgentIds(
        KNOWN_TUI_AGENT_DETECTION_COMMANDS,
        new Set(['freebuff', 'codebuff'])
      )
    ).toEqual(expect.arrayContaining(['freebuff', 'codebuff']))
  })
})
