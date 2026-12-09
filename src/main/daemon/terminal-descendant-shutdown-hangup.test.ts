import { beforeEach, describe, expect, it, vi } from 'vitest'
import { collectDescendantRows } from '../pty-descendant-termination'
import type { ProcessTableRow } from '../pty-process-table-parser'

const { runProcess, terminateDescendantSnapshotWithVerdict } = vi.hoisted(() => ({
  runProcess: vi.fn(),
  terminateDescendantSnapshotWithVerdict: vi.fn()
}))
vi.mock('@quirky/process-host', () => ({ runProcess }))
vi.mock('../pty-descendant-exit-verification', () => ({ terminateDescendantSnapshotWithVerdict }))

import { terminateShutdownDescendants } from './terminal-descendant-shutdown'

const STARTED = 'Mon Jul 13 12:54:47 2026'
const CAPTURED_AT = 1_000

function row(pid: number, ppid: number): ProcessTableRow {
  return { pid, ppid, pgid: pid, startedAt: STARTED }
}

function snapshotOf(...descendants: ProcessTableRow[]): ReturnType<typeof collectDescendantRows> {
  return collectDescendantRows(10, [row(10, 1), ...descendants], CAPTURED_AT)
}

function psOutput(command: string | null): void {
  runProcess.mockResolvedValue(
    command === null
      ? { code: 1, stdout: '', timedOut: false, outputTruncated: false }
      : { code: 0, stdout: command, timedOut: false, outputTruncated: false }
  )
}

async function shellPidFor(
  snapshot: ReturnType<typeof collectDescendantRows>
): Promise<number | undefined> {
  await terminateShutdownDescendants(snapshot, true)
  return terminateDescendantSnapshotWithVerdict.mock.calls[0]?.[1]?.shellPid
}

describe('shutdown descendant hang-up gating', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    terminateDescendantSnapshotWithVerdict.mockResolvedValue('exited')
  })

  it.each(['-zsh\n', '-/bin/zsh\n', 'zsh -l\n', '/bin/bash --login -i\n'])(
    'hangs up a bare interactive shell %j',
    async (command) => {
      psOutput(command)

      await expect(shellPidFor(snapshotOf(row(20, 10)))).resolves.toBe(20)
    }
  )

  it.each(['bash script.sh\n', "zsh -c 'trap cleanup TERM; sleep 60'\n", 'node server.js\n'])(
    'keeps the SIGTERM grace for %j',
    async (command) => {
      psOutput(command)

      await expect(shellPidFor(snapshotOf(row(20, 10)))).resolves.toBeUndefined()
    }
  )

  it('keeps the SIGTERM grace when the command cannot be read', async () => {
    psOutput(null)

    await expect(shellPidFor(snapshotOf(row(20, 10)))).resolves.toBeUndefined()
  })

  it('picks the login shell even when it has running children', async () => {
    psOutput('-zsh\n')

    await expect(shellPidFor(snapshotOf(row(20, 10), row(30, 20)))).resolves.toBe(20)
  })

  it('keeps the SIGTERM grace when login(1) has several children', async () => {
    await expect(shellPidFor(snapshotOf(row(20, 10), row(30, 10)))).resolves.toBeUndefined()
    expect(runProcess).not.toHaveBeenCalled()
  })

  it('never hangs up outside the login wrapper', async () => {
    await terminateShutdownDescendants(snapshotOf(row(20, 10)), false)

    expect(terminateDescendantSnapshotWithVerdict.mock.calls[0]?.[1]?.shellPid).toBeUndefined()
    expect(runProcess).not.toHaveBeenCalled()
  })
})
