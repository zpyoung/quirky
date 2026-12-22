import { describe, expect, it, vi } from 'vitest'
import { buildConnectionDiagnosticsReport } from './connection-diagnostics-report'
import type { ConnectionLogEntry } from '../transport/types'

const NOW = Date.UTC(2026, 6, 9, 22, 0, 0)

type ReportInput = Parameters<typeof buildConnectionDiagnosticsReport>[0]

function buildReport(overrides: Partial<ReportInput> = {}): string {
  return buildConnectionDiagnosticsReport({
    hostName: 'fixture',
    endpoint: 'ws://192.168.1.2:6768',
    state: 'reconnecting',
    reconnectAttempts: 1,
    lastConnectedAt: null,
    platform: 'android 36',
    appVersion: '0.0.47',
    bridgeProtocolVersion: 1,
    entries: [],
    nowMs: NOW,
    ...overrides
  })
}

const errorEntry = (message: string, extra: Partial<ConnectionLogEntry> = {}) => ({
  id: message.slice(0, 16),
  ts: NOW,
  level: 'error' as const,
  message,
  ...extra
})

const byteLength = (text: string) => new TextEncoder().encode(text).byteLength
const lastLine = (report: string) => report.split('\n').at(-1)!
const MARKER = ' … [truncated]'
const PREFIX = `${new Date(NOW).toISOString()} [error] `

describe('buildConnectionDiagnosticsReport', () => {
  it('summarizes a failing Tailscale host with its log', () => {
    const report = buildReport({
      hostName: 'Host 1',
      endpoint: 'ws://100.65.9.106:6768',
      reconnectAttempts: 12,
      lastConnectedAt: NOW - 5 * 60_000,
      platform: 'ios 26.5.1',
      appVersion: '0.0.29',
      desktopAppVersion: '1.4.191',
      entries: [
        errorEntry('WebSocket connect timeout', {
          ts: NOW - 60_000,
          detail: 'No TCP/WS handshake within 12s — endpoint unreachable?'
        })
      ]
    })

    expect(report).toContain('App: Quirky Mobile 0.0.29 · ios 26.5.1')
    expect(report).toContain('Host Quirky version: 1.4.191')
    expect(report).toContain('Endpoint: 100.65.9.106:6768 (Tailscale)')
    expect(report).toContain('State: reconnecting (reconnect attempts: 12)')
    expect(report).toContain('(5m 0s ago)')
    expect(report).toContain(
      '[error] WebSocket connect timeout — No TCP/WS handshake within 12s — endpoint unreachable?'
    )
  })

  it('marks never-connected sessions and empty logs', () => {
    const report = buildReport({ endpoint: 'ws://192.168.1.50:6768', state: 'connecting' })

    expect(report).toContain('Endpoint: 192.168.1.50:6768')
    expect(report).toContain('Host Quirky version: unknown')
    expect(report).not.toContain('(Tailscale)')
    expect(report).toContain('Last connected: never this session')
    expect(report).toContain('No connection events recorded.')
  })

  it('names the bridge version under the app line', () => {
    const lines = buildReport({ platform: 'ios 26', appVersion: '0.0.60' }).split('\n')
    expect(lines.slice(2, 4)).toEqual(['App: Quirky Mobile 0.0.60 · ios 26', 'Bridge protocol: 1'])
  })

  it('explains the most likely cause and redacts credentials before copying', () => {
    const report = buildReport({
      endpoint: 'ws://100.88.90.25:6768',
      activePath: 'tailscale',
      entries: [
        errorEntry('WebSocket connect timeout', {
          ts: NOW - 5_000,
          detail: 'resumeToken=secret-resume-token'
        })
      ]
    })

    expect(report).toContain(
      'Likely cause: The saved Tailscale endpoint did not answer before the connection timeout.'
    )
    expect(report).toContain('Path: active=tailscale')
    expect(report).toContain(
      'Next step: Check the local/VPN network and confirm the desktop is awake.'
    )
    expect(report).toContain('resumeToken=[redacted]')
    expect(report).not.toContain('secret-resume-token')
  })

  it('redacts quoted JSON credentials and never echoes an invalid endpoint', () => {
    const report = buildReport({
      endpoint: 'not-a-url?token=endpoint-secret',
      entries: [
        errorEntry('Connect failed', {
          detail: '{"resumeToken":"json-secret","authorization":"Bearer bearer-secret"}'
        })
      ]
    })

    expect(report).toContain('Endpoint: invalid endpoint')
    expect(report).not.toContain('endpoint-secret')
    expect(report).not.toContain('json-secret')
    expect(report).not.toContain('bearer-secret')
  })

  it('bounds a single event line before submission while preserving its identity', () => {
    const report = buildReport({
      entries: [errorEntry(`newest oversized ${'😀'.repeat(2_000)}`)]
    })

    expect(report).toContain('newest oversized')
    expect(report).toContain('[truncated]')
    expect(byteLength(lastLine(report))).toBeLessThanOrEqual(2048)
  })

  it.each([2047, 2048, 2049])('keeps the existing event boundary at %i bytes', (bytes) => {
    const message = 'a'.repeat(bytes - PREFIX.length)
    const report = buildReport({ entries: [errorEntry(message)] })
    const available = 2048 - PREFIX.length - byteLength(MARKER)
    expect(lastLine(report)).toBe(
      bytes <= 2048 ? `${PREFIX}${message}` : `${PREFIX}${'a'.repeat(available)}${MARKER}`
    )
  })

  it.each(['a', 'é', '界', '😀', '\ud800', '\udc00'])(
    'truncates %j without per-character encoding',
    (token) => {
      const entries = Object.freeze([Object.freeze(errorEntry(token.repeat(3000)))])
      const encode = vi.spyOn(TextEncoder.prototype, 'encode')
      let report: string
      let calls: number
      try {
        report = buildReport({ entries })
        calls = encode.mock.calls.length
      } finally {
        encode.mockRestore()
      }
      const available = 2048 - byteLength(PREFIX + MARKER)
      expect(lastLine(report)).toBe(
        `${PREFIX}${token.repeat(Math.floor(available / byteLength(token)))}${MARKER}`
      )
      expect(calls).toBeLessThanOrEqual(2)
    }
  )
})
