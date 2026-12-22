import { describe, expect, it } from 'vitest'
import { diagnoseConnection } from './connection-diagnostics-analysis'
import type { ConnectionLogEntry } from '../transport/types'

function event(message: string, detail?: string): ConnectionLogEntry {
  return { id: message, ts: 1, level: 'error', message, detail }
}

describe('diagnoseConnection', () => {
  it.each([
    [
      'reports the current healthy path instead of a historical failure',
      'connected',
      'Connection is healthy via Tailscale/direct.',
      'No action needed.'
    ],
    [
      'identifies a Tailscale endpoint timeout',
      'reconnecting',
      'The saved Tailscale endpoint did not answer before the connection timeout.',
      'Check the local/VPN network and confirm the desktop is awake.'
    ]
  ] as const)('%s', (_name, state, likelyCause, nextStep) => {
    expect(
      diagnoseConnection({
        endpoint: 'ws://100.88.90.25:6768',
        state,
        activePath: 'tailscale',
        entries: [event('WebSocket connect timeout')]
      })
    ).toEqual({ likelyCause, nextStep })
  })

  it('classifies the newest failure instead of an older persisted one', () => {
    expect(
      diagnoseConnection({
        endpoint: 'ws://192.168.1.2:6768',
        state: 'reconnecting',
        entries: [
          { ...event('Authentication rejected'), id: 'old', ts: 1 },
          { ...event('WebSocket connect timeout'), id: 'new', ts: 2 }
        ]
      }).likelyCause
    ).toBe('The saved direct endpoint did not answer before the connection timeout.')
  })

  it('ignores failures from before the current app resume boundary', () => {
    const diagnosis = diagnoseConnection({
      endpoint: 'ws://192.168.1.2:6768',
      state: 'connecting',
      activePath: 'lan',
      entries: [
        { ...event('Health check failed'), code: 'liveness-timeout', path: 'lan' },
        { ...event('App returned to foreground'), id: 'resume', ts: 2, code: 'app-resumed' },
        { ...event('WebSocket closed'), id: 'closed', ts: 3, code: 'socket-closed' }
      ]
    })
    expect(diagnosis.likelyCause).toMatch(/^Before the app last resumed:/)
  })
})
