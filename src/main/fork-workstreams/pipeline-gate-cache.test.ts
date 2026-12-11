import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { GateCacheEntry } from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import { cleanTreeHash, gateCacheKey, lookupCache, recordCacheEntry } from './pipeline-gate-cache'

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

function entry(status: GateCacheEntry['status']): GateCacheEntry {
  return {
    status,
    exitCode: status === 'passed' ? 0 : 1,
    ranAt: '2026-12-10T00:00:00.000Z',
    via: 'local',
    ciRunUrl: null,
    outputTail: null,
    waitingForSlotSince: null,
    degraded: null
  }
}

describe('gate cache entries', () => {
  it('keys on the tree hash and command joined by NUL', () => {
    expect(gateCacheKey('abc123', 'pnpm test')).toBe('abc123\u0000pnpm test')
  })

  it('reuses only passed entries for the same tree and command', () => {
    const gateCache = {
      [gateCacheKey('t1', 'build')]: entry('passed'),
      [gateCacheKey('t1', 'test')]: entry('failed')
    }
    expect(lookupCache({ gateCache }, 't1', 'build')?.status).toBe('passed')
    expect(lookupCache({ gateCache }, 't1', 'test')).toBeNull()
    expect(lookupCache({ gateCache }, 't2', 'build')).toBeNull()
    expect(lookupCache({ gateCache: undefined }, 't1', 'build')).toBeNull()
  })

  it('records into a new object without mutating the input', () => {
    const original = { [gateCacheKey('t1', 'build')]: entry('passed') }
    const snapshot = structuredClone(original)
    const next = recordCacheEntry(original, 't1', 'test', entry('passed'))
    expect(original).toEqual(snapshot)
    expect(next).not.toBe(original)
    expect(Object.keys(next).sort()).toEqual(
      [gateCacheKey('t1', 'build'), gateCacheKey('t1', 'test')].sort()
    )
    expect(Object.keys(recordCacheEntry(undefined, 't1', 'build', entry('passed')))).toEqual([
      gateCacheKey('t1', 'build')
    ])
  })
})

describe('cleanTreeHash', () => {
  let repo: string

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), 'gate-cache-'))
    runGit(repo, ['init', '-b', 'main'])
    writeFileSync(join(repo, 'app.txt'), 'v1\n', 'utf8')
    runGit(repo, ['add', '.'])
    runGit(repo, ['commit', '-m', 'init'])
  })

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true })
  })

  it('returns HEAD^{tree} for a clean tree', async () => {
    expect(await cleanTreeHash(repo)).toBe(runGit(repo, ['rev-parse', 'HEAD^{tree}']))
  })

  it('returns null when a tracked file is modified', async () => {
    writeFileSync(join(repo, 'app.txt'), 'v2\n', 'utf8')
    expect(await cleanTreeHash(repo)).toBeNull()
  })

  it('returns null when an untracked file exists', async () => {
    writeFileSync(join(repo, 'new.txt'), 'x\n', 'utf8')
    expect(await cleanTreeHash(repo)).toBeNull()
  })

  it('returns null outside a git repository', async () => {
    const plain = mkdtempSync(join(tmpdir(), 'gate-cache-plain-'))
    try {
      expect(await cleanTreeHash(plain)).toBeNull()
    } finally {
      rmSync(plain, { recursive: true, force: true })
    }
  })
})
