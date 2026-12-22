import { describe, expect, it } from 'vitest'
import { resolveMobileTerminalInputGate } from './terminal-input-connection-gate'
import { buildTerminalSendParams, TERMINAL_INPUT_SEND_OPTIONS } from './terminal-send-request'

describe('terminal input connection gate', () => {
  const gate = (
    connState: Parameters<typeof resolveMobileTerminalInputGate>[0]['connState'],
    activeSessionTabType: string | undefined,
    activeHandle: string | null = 'terminal-a'
  ) => resolveMobileTerminalInputGate({ connState, activeHandle, activeSessionTabType })

  it('Given a live connection on a terminal tab Then composing and sending are both allowed', () => {
    expect(gate('connected', 'terminal')).toEqual({ canCompose: true, canSend: true })
  })

  it('Given a cut connection Then composing stays available while sending is blocked', () => {
    for (const connState of [
      'connecting',
      'handshaking',
      'disconnected',
      'reconnecting',
      'auth-failed'
    ] as const) {
      expect(gate(connState, 'terminal')).toEqual({ canCompose: true, canSend: false })
    }
  })

  it('Given a non-terminal tab or no handle Then neither composing nor sending is allowed', () => {
    const blocked = { canCompose: false, canSend: false }
    for (const tabType of ['markdown', 'file', 'browser']) {
      expect(gate('connected', tabType)).toEqual(blocked)
    }
    expect(gate('connected', 'terminal', null)).toEqual(blocked)
  })

  it('Given a lagging tab list yielding no tab Then the gate treats the type as unknown, not non-terminal', () => {
    expect(gate('disconnected', undefined)).toEqual({ canCompose: true, canSend: false })
  })
})

describe('terminal send request shape', () => {
  it('keeps every keystroke-grade terminal send now-or-never so nothing replays after reconnect', () => {
    // A parked send replays stale bytes into the PTY once the socket comes back.
    expect(TERMINAL_INPUT_SEND_OPTIONS).toEqual({ failWhenDisconnected: true })
  })

  it('tags terminal sends with the device presence lock only when a token exists', () => {
    expect(
      buildTerminalSendParams({ terminal: 't1', text: 'ls', enter: true, deviceToken: 'tok' })
    ).toEqual({ terminal: 't1', text: 'ls', enter: true, client: { id: 'tok', type: 'mobile' } })
    expect(
      buildTerminalSendParams({ terminal: 't1', text: 'ls', enter: false, deviceToken: null })
    ).toEqual({ terminal: 't1', text: 'ls', enter: false })
  })
})
