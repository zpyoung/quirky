import { describe, expect, it } from 'vitest'
import { structuredWorkerVerdict, terminalWorkerVerdict } from './bot-worker-control'

const launched = {
  kind: 'terminal' as const,
  paneKey: 'tab-1:leaf-1',
  worktreeId: 'wt-1',
  launchHandle: 'term_launch',
  ptyId: null
}

describe('terminal worker identity', () => {
  it('proves a worker through its launch handle, then holds it to the PTY that proved it', () => {
    const live = { handle: 'term_launch', ptyId: 'pty-7', connected: true }
    expect(terminalWorkerVerdict(launched, live)).toEqual({ state: 'live', ptyId: 'pty-7' })
    const pinned = { ...launched, ptyId: 'pty-7' }
    // after a restart the handle is reissued; the pinned PTY still proves the same process
    expect(terminalWorkerVerdict(pinned, { ...live, handle: 'term_reissued' })).toEqual({
      state: 'live',
      ptyId: 'pty-7'
    })
  })

  it('reads a reused pane or an ended PTY as exited, and an unproven handle as unverifiable', () => {
    const pinned = { ...launched, ptyId: 'pty-7' }
    expect(
      terminalWorkerVerdict(pinned, { handle: 'term_other', ptyId: 'pty-8', connected: true })
    ).toEqual({ state: 'exited', reason: 'pane-reused' })
    expect(
      terminalWorkerVerdict(pinned, { handle: 'term_launch', ptyId: 'pty-7', connected: false })
    ).toEqual({ state: 'exited', reason: 'pty-exited' })
    expect(terminalWorkerVerdict(launched, null)).toEqual({ state: 'exited', reason: 'pane-gone' })
    // a different handle in the pane before the PTY was pinned proves nothing either way
    expect(
      terminalWorkerVerdict(launched, { handle: 'term_other', ptyId: 'pty-8', connected: true })
    ).toEqual({ state: 'unverifiable', reason: 'identity-unproven' })
    expect(
      terminalWorkerVerdict(
        { ...launched, launchHandle: null },
        { handle: 'term_launch', ptyId: 'pty-7', connected: true }
      )
    ).toEqual({ state: 'unverifiable', reason: 'identity-unproven' })
  })
})

describe('structured worker identity', () => {
  it('tells a live lease, a proven death and an unproven release apart', () => {
    expect(structuredWorkerVerdict(null)).toEqual({ state: 'exited', reason: 'session-gone' })
    expect(structuredWorkerVerdict({ claimStatus: 'live', death: null })).toEqual({
      state: 'live',
      ptyId: null
    })
    expect(
      structuredWorkerVerdict({
        claimStatus: 'released',
        death: { kind: 'exit-observed', hostClosed: false }
      })
    ).toEqual({ state: 'exited', reason: 'process-exit-observed' })
    expect(
      structuredWorkerVerdict({
        claimStatus: 'released',
        death: { kind: 'exit-observed', hostClosed: true }
      })
    ).toEqual({ state: 'exited', reason: 'stopped-by-host' })
    expect(structuredWorkerVerdict({ claimStatus: 'released', death: null })).toEqual({
      state: 'unverifiable',
      reason: 'released-without-proof'
    })
    expect(structuredWorkerVerdict({ claimStatus: 'conflicted', death: null })).toEqual({
      state: 'unverifiable',
      reason: 'owner-conflicted'
    })
  })
})
