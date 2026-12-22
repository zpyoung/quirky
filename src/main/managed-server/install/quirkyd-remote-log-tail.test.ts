import type * as ExecCommandModule from '../../ssh/remote-exec/remote-exec-command'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runProcess } from '@quirky/process-host'
import {
  QUIRKYD_LOG_TAIL_LINES,
  QUIRKYD_LOG_TAIL_MAX_BYTES,
  quirkydLogTailCommand,
  parseQuirkydLogTail,
  withQuirkydLogTail
} from './quirkyd-remote-log-tail'
import { getRemoteHostPlatform } from '../../ssh/ssh-remote-platform'

const execCommand = vi.hoisted(() => vi.fn())
vi.mock('../../ssh/remote-exec/remote-exec-command', async (importOriginal) => ({
  ...(await importOriginal<typeof ExecCommandModule>()),
  execCommand
}))

const linux = getRemoteHostPlatform('linux-x64')
const SLOT = '/home/me/.quirky-remote/quirkyd-1.0.0'
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: execCommand is mocked; the connection is never used.
const conn = {} as never

let dir = ''
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'quirkyd-log-tail-'))
  execCommand.mockReset()
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function numberedLines(count: number): string {
  return Array.from({ length: count }, (_, index) => `line ${index + 1}`).join('\n')
}

describe('quirkyd.log tail', () => {
  it('keeps only the last lines and bytes, redacting secrets', () => {
    const tail = parseQuirkydLogTail(`${numberedLines(100)}\ntoken=abc123secret\n`)
    const lines = (tail ?? '').split('\n')
    expect(lines).toHaveLength(QUIRKYD_LOG_TAIL_LINES)
    expect(lines[0]).toBe('line 62')
    expect(tail).not.toContain('abc123secret')
    expect(tail).toContain('[redacted')

    const huge = parseQuirkydLogTail('x'.repeat(QUIRKYD_LOG_TAIL_MAX_BYTES * 4))
    expect(Buffer.byteLength(huge ?? '', 'utf8')).toBeLessThanOrEqual(QUIRKYD_LOG_TAIL_MAX_BYTES)
    expect(parseQuirkydLogTail('  \n')).toBeNull()
  })

  it('runs the POSIX command against a real file', async () => {
    const slot = join(dir, 'slot')
    mkdirSync(slot)
    writeFileSync(join(slot, 'quirkyd.log'), `${numberedLines(60)}\n`)
    const run = await runProcess({
      program: '/bin/sh',
      args: ['-c', quirkydLogTailCommand(slot)],
      timeoutMs: 5_000
    })
    expect(parseQuirkydLogTail(run.stdout)?.split('\n').at(-1)).toBe('line 60')
    const missing = await runProcess({
      program: '/bin/sh',
      args: ['-c', quirkydLogTailCommand(join(dir, 'absent'))],
      timeoutMs: 5_000
    })
    expect(parseQuirkydLogTail(missing.stdout)).toBeNull()
  })

  it('appends the tail to a failure message, and leaves it alone when the host cannot answer', async () => {
    execCommand.mockResolvedValueOnce('starting\nError: EADDRINUSE\n')
    await expect(withQuirkydLogTail({ conn, host: linux }, SLOT, 'Launch failed.')).resolves.toBe(
      'Launch failed.\nLast lines of quirkyd.log:\nstarting\nError: EADDRINUSE'
    )
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    execCommand.mockRejectedValueOnce(new Error('Connection lost'))
    await expect(withQuirkydLogTail({ conn, host: linux }, SLOT, 'Launch failed.')).resolves.toBe(
      'Launch failed.'
    )
    warn.mockRestore()
  })
})
