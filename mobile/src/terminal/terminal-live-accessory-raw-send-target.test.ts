import { describe, expect, it } from 'vitest'
import { getTerminalLiveAccessoryRawSendTarget } from './terminal-live-accessory-raw-send-target'

describe('terminal live accessory raw send target', () => {
  it.each([
    ['the original terminal is still active', 'terminal-a', 'terminal', 'terminal-a'],
    ['the active terminal changed while waiting', 'terminal-b', 'terminal', null],
    ['the target is not an active terminal tab', 'terminal-a', 'browser', null]
  ])('when %s', (_name, activeHandle, activeSessionTabType, expected) => {
    expect(
      getTerminalLiveAccessoryRawSendTarget({
        targetHandle: 'terminal-a',
        activeHandle,
        activeSessionTabType
      })
    ).toBe(expected)
  })
})
