import { beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { createBridgeDiagnosticReporter } from './bridge-diagnostic-log'

let warned: MockInstance<typeof console.warn>

beforeEach(() => {
  warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  warned.mockClear()
})

function readPart(part: unknown): string {
  return part instanceof Error ? part.message : JSON.stringify(part)
}

function lines(): string[] {
  return warned.mock.calls.map((call) => call.map(readPart).join(' '))
}

type Diagnostic = Parameters<ReturnType<typeof createBridgeDiagnosticReporter>>[0]

const BEFORE_READY = { kind: 'notify-refused', name: 'fault', why: 'before-ready' } as const
const UNGRANTED = { kind: 'notify-refused', name: 'fault', why: 'ungranted' } as const
const NO_SCREEN = { kind: 'route-refused', issue: 'the shell named no screen' } as const

function logged(...diagnostics: Diagnostic[]): string[] {
  const report = createBridgeDiagnosticReporter()
  for (const diagnostic of diagnostics) {
    report(diagnostic)
  }
  return lines()
}

function backlog(
  stream: number,
  size: number,
  ended: 'ack-silence' | 'pending-ceiling' | null = null
): Diagnostic {
  return {
    kind: 'terminal-backlog',
    id: `stream-${stream}`,
    coalescedFrames: size,
    deliveredFrames: size,
    peakPendingBytes: size * 10,
    ended
  }
}

describe('the bridge diagnostic log', () => {
  it('hands the connection log the same once-per-key diagnostics as the console', () => {
    const reported: string[] = []
    const report = createBridgeDiagnosticReporter((diagnostic) => reported.push(diagnostic.kind))
    report({ kind: 'frame-after-close' })
    report({ kind: 'frame-after-close' })
    report(UNGRANTED)
    expect(reported).toEqual(['frame-after-close', 'notify-refused'])
    expect(lines()).toHaveLength(2)
  })

  it('names the notification it refused and why, for each refusal', () => {
    const written = logged(BEFORE_READY, UNGRANTED)
    expect(written).toHaveLength(2)
    expect(written[0]).toContain('fault')
    expect(written[0]).toContain('before-ready')
    expect(written[1]).toContain('ungranted')
  })

  it('still holds one page to a line per refusal, however many frames it posts', () => {
    logged(BEFORE_READY, BEFORE_READY)
    expect(warned).toHaveBeenCalledTimes(1)
  })

  it('says a view outlived its host only for a frame that did', () => {
    const written = logged({ kind: 'frame-after-dispose' }, BEFORE_READY, NO_SCREEN)
    expect(written[0]).toContain('outlived')
    expect(written[1]).not.toContain('outlived')
    expect(written[2]).not.toContain('outlived')
  })

  it('names the key a page was refused a write to', () => {
    const [line] = logged({ kind: 'storage-refused', key: 'quirky:pins:another-host' })
    expect(line).toContain('quirky:pins:another-host')
    expect(line).not.toContain('outlived')
  })

  it('carries what was wrong with the screen the shell named', () => {
    expect(logged(NO_SCREEN)[0]).toContain('the shell named no screen')
  })

  it('carries the cause of the kinds that have one', () => {
    const written = logged(
      { kind: 'refused', refusal: 'malformed-json' },
      { kind: 'post-failed', error: new Error('no view') },
      { kind: 'notify-failed', error: new Error('the listener threw') }
    )
    expect(written[0]).toContain('malformed-json')
    expect(written[1]).toContain('no view')
    expect(written[2]).toContain('the listener threw')
  })

  // the only evidence of how a held stream died, since the page only ever hears `overflow`
  it('reports what a held terminal stream did, rather than calling it an outlived view', () => {
    const [line] = logged({
      kind: 'terminal-backlog',
      id: 'stream-1',
      coalescedFrames: 9,
      deliveredFrames: 4,
      peakPendingBytes: 131_072,
      ended: 'ack-silence'
    })
    expect(line).not.toContain('outlived')
    for (const part of ['stream-1', '9', '4', '131072', 'ack-silence']) {
      expect(line).toContain(part)
    }
  })

  it('keeps one line per stream, so a second terminal is not buried by the first', () => {
    const written = logged(backlog(1, 1), backlog(2, 2, 'pending-ceiling'), backlog(1, 3))
    expect(written).toHaveLength(2)
    expect(written[1]).toContain('stream-2')
  })
})
