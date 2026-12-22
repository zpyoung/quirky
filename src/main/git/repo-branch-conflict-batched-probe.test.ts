// Why: the batched `cat-file --batch-check` conflict probe exists to avoid one `show-ref`
// subprocess per remote; these tests pin the resulting subprocess count at 58 remotes.

import { beforeEach, describe, expect, it, vi } from 'vitest'

const { gitExecFileAsyncMock } = vi.hoisted(() => ({ gitExecFileAsyncMock: vi.fn() }))

vi.mock('./runner', () => ({ gitExecFileAsync: gitExecFileAsyncMock }))

import { getBranchConflictKind } from './repo-branch-conflict'

const REMOTES = Array.from({ length: 58 }, (_, index) => `r${index}`)
const BRANCH = 'user/feature'
type GitExecOptions = { stdin?: string }

/** Answers the conflict probe's git commands for a repo with no matching ref anywhere. */
function installRunner(): { argv: string[][] } {
  const argv: string[][] = []
  gitExecFileAsyncMock.mockImplementation(async (args: string[], options: GitExecOptions = {}) => {
    argv.push(args)
    if (args[0] === 'for-each-ref') {
      return { stdout: '', stderr: '' }
    }
    if (args[0] === 'rev-parse') {
      throw new Error('local branch is absent')
    }
    if (args[0] === 'remote') {
      return { stdout: `${REMOTES.join('\n')}\n`, stderr: '' }
    }
    if (args[0] === 'show-ref') {
      throw Object.assign(new Error('missing ref'), { code: 1, stderr: '' })
    }
    if (args[0] === 'cat-file') {
      const payload = `${(options.stdin ?? '')
        .split('\n')
        .filter(Boolean)
        .map((ref) => `${ref} missing`)
        .join('\n')}\n`
      return { stdout: payload, stderr: '' }
    }
    throw new Error(`unexpected git command: ${args.join(' ')}`)
  })
  return { argv }
}

function countSubcommand(argv: readonly string[][], subcommand: string): number {
  return argv.filter((args) => args[0] === subcommand).length
}

describe('getBranchConflictKind batched remote probe', () => {
  beforeEach(() => {
    gitExecFileAsyncMock.mockReset()
  })

  it('answers from one batched subprocess instead of one show-ref per remote', async () => {
    const { argv } = installRunner()

    await expect(getBranchConflictKind('/repo', BRANCH)).resolves.toBeNull()

    expect(countSubcommand(argv, 'cat-file')).toBe(1)
    expect(countSubcommand(argv, 'show-ref')).toBe(0)
  })

  it('still falls back to per-ref probes when the batch itself fails', async () => {
    gitExecFileAsyncMock.mockImplementation(async (args: string[]) => {
      if (args[0] === 'for-each-ref') {
        return { stdout: '', stderr: '' }
      }
      if (args[0] === 'rev-parse') {
        throw new Error('local branch is absent')
      }
      if (args[0] === 'remote') {
        return { stdout: `${REMOTES.join('\n')}\n`, stderr: '' }
      }
      if (args[0] === 'cat-file') {
        throw new Error('cat-file is unavailable on this host')
      }
      if (args[0] === 'show-ref') {
        return { stdout: '', stderr: '' }
      }
      throw new Error(`unexpected git command: ${args.join(' ')}`)
    })

    await expect(getBranchConflictKind('/repo', BRANCH)).resolves.toBe('remote')
  })
})
