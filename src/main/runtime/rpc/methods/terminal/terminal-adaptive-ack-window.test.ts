import { describe, expect, it } from 'vitest'
import { AdaptiveTerminalAckWindow } from './terminal-adaptive-ack-window'
import { TERMINAL_MULTIPLEX_ACK_BATCH_BYTES } from '../../../../../shared/terminal-multiplex-flow-control'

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
})
