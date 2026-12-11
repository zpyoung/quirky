import { describe, expect, it, vi } from 'vitest'
import type { TerminalOutputMeta } from '../../terminal-output-frame-chunks'
import { PhoneTerminalResumeLeases } from './phone-terminal-resume-leases'

const binding = { ptyId: 'term-pty', processIncarnation: 'first', generation: 1 }
const viewport = { cols: 75, rows: 24 }

function terminal() {
  let sequence = 10
  let grid = viewport
  let onData: ((data: string, meta?: TerminalOutputMeta) => void) | undefined
  let onResize: (() => void) | undefined
  const leases = new PhoneTerminalResumeLeases()
  const stream = leases.acquire(binding, {
    sequence: () => sequence,
    grid: () => grid,
    onOutput: (receiver) => {
      onData = receiver
      return () => {
        onData = undefined
      }
    },
    onResize: (receiver) => {
      onResize = receiver
      return () => {
        onResize = undefined
      }
    }
  })
  return {
    leases,
    stream,
    emit(data: string, cwd?: string) {
      sequence += data.length
      onData?.(data, { seq: sequence, rawLength: data.length, cwd })
      return sequence
    },
    resize(next: typeof viewport) {
      grid = next
      onResize?.()
    },
    anchor() {
      const token = stream.anchor('phone-a', sequence, grid)
      if (!token) {
        throw new Error('expected initial resume token')
      }
      return { token, seq: sequence }
    }
  }
}

describe('phone terminal resume', () => {
  it('resumes exactly after a published receipt with cwd, once and only for the paired phone', () => {
    const term = terminal()
    const { token } = term.anchor()
    const seq = term.emit('painted\n')
    term.stream.point(seq)
    term.stream.close()
    const latest = term.emit('missed\n', '/workspace/new-directory')
    expect(term.leases.spend('phone-b', { token, seq })).toBeUndefined()
    const grant = term.leases.spend('phone-a', { token, seq })
    expect(grant?.replay(binding, viewport)).toEqual({
      seq: latest,
      data: 'missed\n',
      cwd: '/workspace/new-directory'
    })
    grant?.release()
    expect(term.leases.spend('phone-a', { token, seq })).toBeUndefined()
  })

  it.each([
    'grid changed and changed back',
    'reply query',
    'replaced PTY',
    'discarded prefix'
  ] as const)('falls back to a full snapshot after %s', (reason) => {
    const term = terminal()
    const resume = term.anchor()
    term.stream.close()
    if (reason === 'grid changed and changed back') {
      term.resize({ cols: 90, rows: 24 })
      term.emit('resized output')
      term.resize(viewport)
    } else if (reason === 'reply query') {
      term.emit('\x1b[')
      term.emit('6n')
    } else if (reason === 'discarded prefix') {
      term.emit('X'.repeat(64 * 1024 + 1))
    }
    const grant = term.leases.spend('phone-a', resume)
    const owner = reason === 'replaced PTY' ? { ...binding, generation: 2 } : binding
    expect(grant?.replay(owner, viewport)).toBeNull()
    grant?.release()
  })

  it('spends a token presented while live, and expires retired receipts', () => {
    vi.useFakeTimers()
    try {
      const first = terminal()
      const live = first.anchor()
      expect(first.leases.spend('phone-a', live)).toBeUndefined()
      first.stream.close()
      expect(first.leases.spend('phone-a', live)).toBeUndefined()
      const second = terminal()
      const retired = second.anchor()
      second.stream.close()
      vi.advanceTimersByTime(120_000)
      expect(second.leases.spend('phone-a', retired)).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })
})
