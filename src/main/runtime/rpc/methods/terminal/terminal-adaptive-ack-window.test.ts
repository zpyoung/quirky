import { describe, expect, it } from 'vitest'
import { AdaptiveTerminalAckWindow } from './terminal-adaptive-ack-window'
import {
  TERMINAL_MULTIPLEX_ACK_BATCH_BYTES,
  TERMINAL_MULTIPLEX_PENDING_MAX_BYTES,
  TERMINAL_STREAM_CHUNK_BYTES
} from '../../../../../shared/terminal-multiplex-flow-control'

const legacyWindow = 2 * 1024 * 1024

function sampleLink(rttMs: number, bytesPerSample: number): AdaptiveTerminalAckWindow {
  const window = new AdaptiveTerminalAckWindow()
  window.recordSend(0, 0)
  window.recordAck(rttMs, 64 * 1024, 64 * 1024, true)
  for (let i = 1; i <= 3; i++) {
    window.recordAck(rttMs + i * 100, bytesPerSample, legacyWindow, true)
  }
  return window
}

describe('adaptive terminal ACK window', () => {
  it('reduces outstanding output on a slow link without dropping below one ACK batch', () => {
    expect(sampleLink(200, 96 * 1024).windowBytes(600, legacyWindow)).toBe(393_216)
    expect(sampleLink(65, 10 * 1024).windowBytes(400, legacyWindow)).toBe(
      TERMINAL_MULTIPLEX_ACK_BATCH_BYTES
    )
  })

  it('keeps the legacy window on a LAN or a high-throughput link', () => {
    expect(sampleLink(10, 10 * 1024).windowBytes(400, legacyWindow)).toBe(legacyWindow)
    expect(sampleLink(130, 512 * 1024).windowBytes(500, legacyWindow)).toBe(legacyWindow)
  })

  it('stops pacing on stale samples and a changed path', () => {
    expect(sampleLink(200, 96 * 1024).windowBytes(61_000, legacyWindow)).toBe(legacyWindow)
    const moved = sampleLink(200, 96 * 1024)
    moved.recordSend(600, 0)
    moved.recordAck(610, 4 * 1024, 4 * 1024, false)
    expect(moved.windowBytes(611, legacyWindow)).toBe(legacyWindow)
  })

  it('releases the initial probe window if the link never supplies a clean sample', () => {
    const window = new AdaptiveTerminalAckWindow()
    expect(window.windowBytes(0, legacyWindow)).toBe(64 * 1024)
    expect(window.windowBytes(4_001, legacyWindow)).toBe(legacyWindow)
  })

  it('ends the probe only when the pending queue leaves room for one more chunk', () => {
    const nearCap = TERMINAL_MULTIPLEX_PENDING_MAX_BYTES - TERMINAL_STREAM_CHUNK_BYTES
    const window = new AdaptiveTerminalAckWindow()
    expect(window.windowBytes(0, legacyWindow)).toBe(64 * 1024)
    expect(window.releaseProbeNearOverflow(1, nearCap - 1)).toBe(false)
    expect(window.windowBytes(2, legacyWindow)).toBe(64 * 1024)
    expect(window.releaseProbeNearOverflow(3, nearCap)).toBe(true)
    expect(window.windowBytes(4, legacyWindow)).toBe(legacyWindow)
    expect(window.releaseProbeNearOverflow(5, nearCap)).toBe(false)
  })

  it('does not touch a measured link or a probe that already timed out', () => {
    const nearCap = TERMINAL_MULTIPLEX_PENDING_MAX_BYTES - TERMINAL_STREAM_CHUNK_BYTES
    const measured = sampleLink(200, 96 * 1024)
    expect(measured.releaseProbeNearOverflow(600, nearCap)).toBe(false)
    expect(measured.windowBytes(600, legacyWindow)).toBe(393_216)
    const timedOut = new AdaptiveTerminalAckWindow()
    expect(timedOut.windowBytes(0, legacyWindow)).toBe(64 * 1024)
    expect(timedOut.releaseProbeNearOverflow(4_001, nearCap)).toBe(false)
  })
})
