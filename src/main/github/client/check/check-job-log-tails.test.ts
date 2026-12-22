import {
  spawnMock,
  spawnChild,
  answerSpawns,
  load,
  installFakeProcessHooks
} from './check-process-fixture'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SpawnOptions } from 'node:child_process'
import { completeFakeSpawn } from '../../../../shared/__fixtures__/fake-spawned-child'
import { attachLogFixture, failedLogJob } from './check-job-log-test-fixture'
import { prCheckLogTailCache } from './check-job-log-tails'
import parserFixture from './__fixtures__/gh-api-unknown-escape-flag.json'

let raw = 'Error: retained diagnostic'
function answerWithAccountTokens(argv: string[]) {
  const user = argv[argv.indexOf('--user') + 1]
  return {
    stdout: argv.includes('--help') ? '--user' : argv[0] === 'auth' ? `bound-${user}` : raw
  }
}
const attachOne = (settings?: Parameters<typeof attachLogFixture>[1]) =>
  attachLogFixture([failedLogJob()], settings)
const attachTwice = (settings?: Parameters<typeof attachLogFixture>[1]) =>
  Promise.all([attachOne(settings), attachOne(settings)])
installFakeProcessHooks({ drainMs: 0 })

describe('completed scoped excerpts through actual capture and runner', () => {
  beforeEach(() => {
    raw = 'Error: retained diagnostic'
    answerSpawns(answerWithAccountTokens)
  })
  it.each([1, 5])(
    'coalesces two cold %s-job callers, sequentially, and uses warm zero downloads',
    async (count) => {
      const first = Array.from({ length: count }, (_, i) => failedLogJob(i + 1))
      const second = first.map((job) => ({ ...job }))
      const pending = Promise.all([attachLogFixture(first), attachLogFixture(second)])
      await vi.advanceTimersByTimeAsync(0)
      await pending
      expect(spawnMock).toHaveBeenCalledTimes(count)
      expect(load.peak).toBe(1)
      expect(first).toEqual(second)
      await attachLogFixture(first)
      expect(spawnMock).toHaveBeenCalledTimes(count)
      expect(first.every((job) => job.logState === 'available')).toBe(true)
    }
  )
  it('retries an unchanged failed job and caches only its later successful result', async () => {
    spawnMock.mockImplementationOnce(() => {
      const child = spawnChild()
      queueMicrotask(() => completeFakeSpawn(child, { stderr: 'temporary failure', code: 1 }))
      return child
    })
    const jobs = [failedLogJob()]
    await attachLogFixture(jobs)
    expect(jobs[0]).toMatchObject({
      id: 77,
      completedAt: 'done',
      logTail: null,
      logState: 'error',
      name: 'job 77'
    })
    expect(prCheckLogTailCache.size).toBe(0)
    await attachLogFixture(jobs)
    expect(jobs[0]).toMatchObject({ logState: 'available', logTail: raw })
    await attachLogFixture(jobs)
    expect(spawnMock).toHaveBeenCalledTimes(2)
  })
  it.each([1, 5])(
    'shares old-parser %s-job callers with two physical attempts per unique job',
    async (count) => {
      answerSpawns((argv) =>
        argv.includes('--allow-escape-sequences')
          ? { code: parserFixture.code, stderr: parserFixture.stderr }
          : { stdout: 'retrieved' }
      )
      const jobs = () => Array.from({ length: count }, (_, i) => failedLogJob(i + 1))
      await Promise.all([attachLogFixture(jobs()), attachLogFixture(jobs())])
      expect(spawnMock).toHaveBeenCalledTimes(count * 2)
      expect(
        spawnMock.mock.calls.filter((call) => call[1].includes('--allow-escape-sequences'))
      ).toHaveLength(count)
      expect(load.peak).toBe(1)
      await attachLogFixture(jobs())
      expect(spawnMock).toHaveBeenCalledTimes(count * 2)
    }
  )
  it.each(['', ' \t \n'])(
    'stores successful exact empty versus whitespace distinctly %#',
    async (value) => {
      raw = value
      const jobs = [failedLogJob()]
      await attachLogFixture(jobs)
      await attachLogFixture(jobs)
      expect(spawnMock).toHaveBeenCalledOnce()
      expect(jobs[0]).toMatchObject({
        logState: value.length ? 'available' : 'empty',
        logTail: value.length ? value : null
      })
      expect([...prCheckLogTailCache.values()][0]).toEqual({
        logState: value.length ? 'available' : 'empty',
        logTail: value.length ? value : null
      })
    }
  )
  it.each([{ status: 'in_progress' }, { completedAt: null }, { completedAt: '' }])(
    'does not cache volatile or missing-completion output %#',
    async (fields) => {
      const jobs = [failedLogJob(77, fields)]
      await attachLogFixture(jobs)
      await attachLogFixture(jobs)
      expect(spawnMock).toHaveBeenCalledTimes(2)
      expect(prCheckLogTailCache.size).toBe(0)
    }
  )
  it('selects the first five eligible IDs, includes warm hits, and retains partial successes', async () => {
    await attachLogFixture([failedLogJob(1)])
    answerSpawns((argv) =>
      argv.some((arg) => arg.endsWith('/2/logs'))
        ? { code: 1, stderr: 'ordinary failure' }
        : answerWithAccountTokens(argv)
    )
    const jobs = [
      failedLogJob(10, { conclusion: 'success' }),
      failedLogJob(11, { id: null }),
      ...Array.from({ length: 6 }, (_, i) => failedLogJob(i + 1))
    ]
    await attachLogFixture(jobs)
    expect(spawnMock).toHaveBeenCalledTimes(5)
    expect(jobs.map((job) => job.logState)).toEqual([
      'not_requested',
      'not_requested',
      'available',
      'error',
      'available',
      'available',
      'available',
      'not_requested'
    ])
    expect(load.peak).toBe(1)
  })
  it('bounds owned encoded cache content with FIFO eviction and five-job payload', async () => {
    raw = '🙂'.repeat(6000)
    for (let id = 1; id <= 129; id += 1) {
      await attachLogFixture([failedLogJob(id)])
    }
    expect(prCheckLogTailCache.size).toBe(128)
    const tails = [...prCheckLogTailCache.values()].map((entry) => entry.logTail ?? '')
    expect(tails.every((tail) => Buffer.byteLength(tail) <= 16 * 1024)).toBe(true)
    expect(tails.reduce((bytes, tail) => bytes + Buffer.byteLength(tail), 0)).toBe(128 * 16 * 1024)
    const jobs = Array.from({ length: 5 }, (_, i) => failedLogJob(i + 125))
    await attachLogFixture(jobs)
    expect(jobs.reduce((bytes, job) => bytes + Buffer.byteLength(job.logTail ?? ''), 0)).toBe(
      80 * 1024
    )
    jobs[0].logTail = 'caller mutation'
    await attachLogFixture([failedLogJob(125)])
    expect(spawnMock).toHaveBeenCalledTimes(129)
    await attachLogFixture([failedLogJob(1)])
    expect(spawnMock).toHaveBeenCalledTimes(130)
  })
  it('partitions repository, completion, env and folder scopes', async () => {
    await attachOne()
    await attachLogFixture([failedLogJob(77, { completedAt: 'later' })])
    await attachOne({ repo: { owner: 'other', repo: 'widgets' } })
    await attachOne({
      options: { cwd: '/other-folder', env: { GH_TOKEN: 'fixture-token' } }
    })
    await attachOne({
      options: { cwd: '/folder', env: { GH_TOKEN: 'different' } }
    })
    expect(spawnMock).toHaveBeenCalledTimes(5)
    await attachOne()
    expect(spawnMock).toHaveBeenCalledTimes(5)
  })
  it.each(['github.com', 'github.localhost', 'github.enterprise.test'])(
    'proven bound %s is cold/warm/concurrent 1/0/1 and isolates exact account user',
    async (host) => {
      const repo = { owner: 'acme', repo: 'widgets', host }
      const options = { cwd: '/folder', ghAccount: { host, user: 'Alice' }, env: {} }
      await attachOne({ repo, options })
      const countLogs = () => spawnMock.mock.calls.filter((call) => call[1][0] === 'api').length
      expect(countLogs()).toBe(1)
      await attachOne({ repo, options })
      expect(countLogs()).toBe(1)
      prCheckLogTailCache.clear()
      await attachTwice({ repo, options })
      expect(countLogs()).toBe(2)
      await attachOne({
        repo,
        options: { ...options, ghAccount: { host, user: 'alice' } }
      })
      expect(countLogs()).toBe(3)
      const api = spawnMock.mock.calls.find((call) => call[1][0] === 'api')
      expect(
        api?.[2].env[host === 'github.enterprise.test' ? 'GH_ENTERPRISE_TOKEN' : 'GH_TOKEN']
      ).toBe('bound-Alice')
    }
  )
  it('classic Enterprise secondary token retains 1/0/1 and changed token misses', async () => {
    const repo = { owner: 'acme', repo: 'widgets', host: 'github.enterprise.test' }
    const options = {
      cwd: '/folder',
      env: { GH_ENTERPRISE_TOKEN: '', GITHUB_ENTERPRISE_TOKEN: 'secondary' }
    }
    await attachOne({ repo, options })
    await attachOne({ repo, options })
    expect(spawnMock).toHaveBeenCalledOnce()
    prCheckLogTailCache.clear()
    await attachTwice({ repo, options })
    expect(spawnMock).toHaveBeenCalledTimes(2)
    expect(spawnMock.mock.calls[1][2].env.GITHUB_ENTERPRISE_TOKEN).toBe('secondary')
    await attachOne({
      repo,
      options: { ...options, env: { GITHUB_ENTERPRISE_TOKEN: 'changed' } }
    })
    expect(spawnMock).toHaveBeenCalledTimes(3)
  })
  it.each(['github.com', 'tenant.ghe.com', 'api.github.com', 'github.com:443'])(
    'unproven %s bypass is 1/1/2',
    async (host) => {
      const repo = { owner: 'acme', repo: 'widgets', host }
      const options = {
        cwd: '/folder',
        env: host === 'github.com' ? {} : { GH_TOKEN: 'fixture-token' }
      }
      await attachOne({ repo, options })
      await attachOne({ repo, options })
      expect(spawnMock).toHaveBeenCalledTimes(2)
      await attachTwice({ repo, options })
      expect(spawnMock).toHaveBeenCalledTimes(4)
      expect(prCheckLogTailCache.size).toBe(0)
    }
  )
})

describe('execution snapshot is the environment actually captured', () => {
  it.each(['output', ''])(
    'pins inherited A through a parser fallback while a new B caller executes separately %#',
    async (value) => {
      vi.stubEnv('GH_TOKEN', 'snapshot-A')
      spawnMock.mockImplementation((_program, argv: string[], options: SpawnOptions) => {
        const child = spawnChild()
        if (options.env?.GH_TOKEN === 'snapshot-A' && argv.includes('--allow-escape-sequences')) {
          queueMicrotask(() => {
            vi.stubEnv('GH_TOKEN', 'snapshot-B')
            completeFakeSpawn(child, {
              code: 1,
              stderr: 'unknown flag: --allow-escape-sequences\n'
            })
          })
        } else {
          queueMicrotask(() => completeFakeSpawn(child, { stdout: value }))
        }
        return child
      })
      const options = { cwd: '/folder' }
      const first = [failedLogJob()]
      await attachLogFixture(first, { options })
      expect(spawnMock.mock.calls.slice(0, 2).map((call) => call[2].env.GH_TOKEN)).toEqual([
        'snapshot-A',
        'snapshot-A'
      ])
      const second = [failedLogJob()]
      await attachLogFixture(second, { options })
      expect(spawnMock.mock.calls[2][2].env.GH_TOKEN).toBe('snapshot-B')
      vi.stubEnv('GH_TOKEN', 'snapshot-A')
      await attachOne({ options })
      expect(spawnMock).toHaveBeenCalledTimes(3)
      expect(prCheckLogTailCache.size).toBe(2)
      expect(first[0].logState).toBe(value ? 'available' : 'empty')
    }
  )
  it('owns override env before deferred spawn and does not inherit missing keys', async () => {
    vi.stubEnv('GH_TOKEN', 'ambient')
    const env = { GITHUB_TOKEN: 'override-A', GH_PROMPT_DISABLED: '' }
    answerSpawns((_argv, options) => ({ stdout: options.env?.GITHUB_TOKEN }))
    const jobs = [failedLogJob()]
    const result = attachLogFixture(jobs, { options: { cwd: '/folder', env } })
    env.GITHUB_TOKEN = 'override-B'
    await result
    expect(spawnMock.mock.calls[0][2].env).toMatchObject({
      GITHUB_TOKEN: 'override-A',
      GH_PROMPT_DISABLED: ''
    })
    expect(spawnMock.mock.calls[0][2].env.GH_TOKEN).toBeUndefined()
    expect(jobs[0].logTail).toBe('override-A')
  })
  it('old tenancy credential selection ignores injected cloud token and bypasses B to C stored-account reuse', async () => {
    let stored = 'stored-B'
    answerSpawns((argv, options) => {
      if (argv[0] === 'api') {
        expect(options.env?.GH_TOKEN).toBe('requested-A')
      }
      return {
        stdout: argv.includes('--help') ? '--user' : argv[0] === 'auth' ? 'requested-A' : stored
      }
    })
    const repo = { owner: 'acme', repo: 'widgets', host: 'tenant.ghe.com' }
    const options = {
      cwd: '/folder',
      ghAccount: { host: repo.host, user: 'requested-user' },
      env: {}
    }
    const jobs = [failedLogJob()]
    await attachLogFixture(jobs, { repo, options })
    expect(jobs[0].logTail).toBe('stored-B')
    stored = 'stored-C'
    await attachLogFixture(jobs, { repo, options })
    expect(jobs[0].logTail).toBe('stored-C')
    expect(spawnMock.mock.calls.filter((call) => call[1][0] === 'api')).toHaveLength(2)
    expect(prCheckLogTailCache.size).toBe(0)
  })
  it('equivalent option ordering shares but a changed applicable or ignored env value misses conservatively', async () => {
    answerSpawns((_argv, options) => ({
      stdout: options.env?.GH_TOKEN || options.env?.GITHUB_TOKEN
    }))
    await Promise.all([
      attachOne({
        options: {
          cwd: '/folder',
          encoding: 'utf-8',
          env: { GH_TOKEN: ' ', GITHUB_TOKEN: 'secondary' }
        }
      }),
      attachOne({
        options: {
          env: { GITHUB_TOKEN: 'secondary', GH_TOKEN: ' ' },
          encoding: 'utf-8',
          cwd: '/folder'
        }
      })
    ])
    expect(spawnMock).toHaveBeenCalledOnce()
    await attachOne({
      options: { cwd: '/folder', env: { GH_TOKEN: ' ', GITHUB_TOKEN: 'changed-secondary' } }
    })
    await attachOne({
      options: {
        cwd: '/folder',
        env: { GH_TOKEN: ' ', GITHUB_TOKEN: 'changed-secondary', IGNORED_FIXTURE: 'changed' }
      }
    })
    expect(spawnMock).toHaveBeenCalledTimes(3)
  })
})
