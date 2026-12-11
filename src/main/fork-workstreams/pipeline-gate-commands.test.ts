import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GateCacheEntry } from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import { cleanTreeHash, gateCacheKey, recordCacheEntry } from './pipeline-gate-cache'
import { runGateCommands, type RunGateCommandsInput } from './pipeline-gate-commands'

function runGit(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com'
    }
  }).trim()
}

const FIXED_NOW = new Date('2026-12-10T12:00:00.000Z')

describe('runGateCommands', () => {
  let repo: string
  let head: string

  function input(overrides: Partial<RunGateCommandsInput>): RunGateCommandsInput {
    return {
      repoPath: repo,
      memberKey: 'member-1',
      kind: 'merge',
      base: 'base-sha',
      commands: [],
      ci: null,
      timeoutSeconds: 30,
      head,
      now: () => FIXED_NOW,
      ...overrides
    }
  }

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), 'gate-commands-'))
    runGit(repo, ['init', '-b', 'main'])
    writeFileSync(join(repo, 'app.txt'), 'v1\n', 'utf8')
    runGit(repo, ['add', '.'])
    runGit(repo, ['commit', '-m', 'init'])
    head = runGit(repo, ['rev-parse', 'HEAD'])
  })

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true })
  })

  it('passes when every command exits 0 and records each in the cache updates', async () => {
    const treeHash = await cleanTreeHash(repo)
    const { record, cacheUpdates } = await runGateCommands(input({ commands: ['true', 'echo ok'] }))
    expect(record).toMatchObject({
      kind: 'merge',
      memberKey: 'member-1',
      base: 'base-sha',
      head,
      commands: ['true', 'echo ok'],
      result: 'passed',
      via: 'local',
      ciRunUrl: null,
      failedCommand: null,
      at: FIXED_NOW.toISOString()
    })
    expect(record.id).toBeTruthy()
    expect(Object.keys(cacheUpdates).sort()).toEqual(
      [gateCacheKey(treeHash!, 'true'), gateCacheKey(treeHash!, 'echo ok')].sort()
    )
    expect(cacheUpdates[gateCacheKey(treeHash!, 'true')]).toMatchObject({
      status: 'passed',
      exitCode: 0,
      via: 'local'
    })
  })

  it('gives each record a distinct id', async () => {
    const first = await runGateCommands(input({ commands: ['true'] }))
    const second = await runGateCommands(input({ commands: ['true'] }))
    expect(first.record.id).not.toBe(second.record.id)
  })

  it('stops at the first failing command and keeps earlier cache updates', async () => {
    const marker = join(repo, 'ran-third')
    const { record, cacheUpdates } = await runGateCommands(
      input({
        commands: ['true', 'echo boom; exit 1', `touch ${marker}`]
      })
    )
    expect(record.result).toBe('failed')
    expect(record.failedCommand).toBe('echo boom; exit 1')
    expect(record.outputTail).toContain('boom')
    expect(existsSync(marker)).toBe(false)
    expect(Object.keys(cacheUpdates)).toHaveLength(1)
  })

  it('maps exit 127 to check-error', async () => {
    const { record } = await runGateCommands(input({ commands: ['exit 127'] }))
    expect(record.result).toBe('check-error')
    expect(record.failedCommand).toBe('exit 127')
  })

  it('maps a timeout to check-error', async () => {
    const { record } = await runGateCommands(input({ commands: ['sleep 5'], timeoutSeconds: 0.2 }))
    expect(record.result).toBe('check-error')
    expect(record.outputTail).toContain('timed out')
  })

  it('skips a command with a passed cache entry for the clean tree', async () => {
    const treeHash = await cleanTreeHash(repo)
    const cached: GateCacheEntry = {
      status: 'passed',
      exitCode: 0,
      ranAt: '2026-12-09T00:00:00.000Z',
      via: 'local',
      ciRunUrl: null,
      outputTail: null,
      waitingForSlotSince: null,
      degraded: null
    }
    const cache = recordCacheEntry(undefined, treeHash!, 'exit 1', cached)
    const { record, cacheUpdates } = await runGateCommands(input({ commands: ['exit 1'], cache }))
    expect(record.result).toBe('passed')
    expect(cacheUpdates).toEqual({})
  })

  it('ignores a failed cache entry and runs the command', async () => {
    const treeHash = await cleanTreeHash(repo)
    const cache = recordCacheEntry(undefined, treeHash!, 'exit 1', {
      status: 'failed',
      exitCode: 1,
      ranAt: '2026-12-09T00:00:00.000Z',
      via: 'local',
      ciRunUrl: null,
      outputTail: null,
      waitingForSlotSince: null,
      degraded: null
    })
    const { record } = await runGateCommands(input({ commands: ['exit 1'], cache }))
    expect(record.result).toBe('failed')
  })

  it('neither reuses nor records cache entries for a dirty tree', async () => {
    const treeHash = await cleanTreeHash(repo)
    const cache = recordCacheEntry(undefined, treeHash!, 'exit 1', {
      status: 'passed',
      exitCode: 0,
      ranAt: '2026-12-09T00:00:00.000Z',
      via: 'local',
      ciRunUrl: null,
      outputTail: null,
      waitingForSlotSince: null,
      degraded: null
    })
    writeFileSync(join(repo, 'dirty.txt'), 'x\n', 'utf8')
    const failing = await runGateCommands(input({ commands: ['exit 1'], cache }))
    expect(failing.record.result).toBe('failed')
    const passing = await runGateCommands(input({ commands: ['true'] }))
    expect(passing.record.result).toBe('passed')
    expect(passing.cacheUpdates).toEqual({})
  })

  describe('CI mode', () => {
    const ci = { provider: 'github', workflow: 'gate.yml', inputs: { suite: 'full' } } as const

    it('dispatches once for the whole gate and records the run url', async () => {
      const dispatch = vi.fn().mockResolvedValue({
        result: 'passed',
        runUrl: 'https://github.com/o/r/actions/runs/1',
        outputTail: null
      })
      const { record, cacheUpdates } = await runGateCommands(
        input({ commands: ['a', 'b'], ci, remote: 'origin', branch: 'feature' }),
        { dispatchCiRun: dispatch }
      )
      expect(dispatch).toHaveBeenCalledTimes(1)
      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({ remote: 'origin', branch: 'feature', head, ci })
      )
      expect(record).toMatchObject({
        result: 'passed',
        via: 'ci',
        ciRunUrl: 'https://github.com/o/r/actions/runs/1',
        failedCommand: null
      })
      expect(cacheUpdates).toEqual({})
    })

    it('reports check-error without dispatching when remote or branch is missing', async () => {
      const dispatch = vi.fn()
      const { record } = await runGateCommands(input({ commands: ['a'], ci }), {
        dispatchCiRun: dispatch
      })
      expect(dispatch).not.toHaveBeenCalled()
      expect(record).toMatchObject({ result: 'check-error', via: 'ci' })
    })
  })
})
