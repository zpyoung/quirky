import { isAbsolute } from 'node:path'
import { EventEmitter } from 'node:events'
import type { ChildProcess } from 'node:child_process'
import { spawnProcess } from '@quirky/process-host'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as BundledRipgrepPath from '../ripgrep/bundled-ripgrep-path'
import type { RuntimeStore } from '../runtime/runtime-store-contract'
import type { SearchResult } from '../../shared/code-search-types'
import { createLocalFilesystemProvider } from './local-filesystem-provider'

const {
  resolveAuthorizedPathMock,
  bundledRipgrepCommandMock,
  spawnMock,
  parseWslPathMock,
  toWindowsWslPathMock
} = vi.hoisted(() => ({
  resolveAuthorizedPathMock: vi.fn(),
  bundledRipgrepCommandMock: vi.fn(),
  spawnMock: vi.fn(),
  parseWslPathMock: vi.fn((_value: string): { distro: string } | null => null),
  toWindowsWslPathMock: vi.fn((value: string) => value)
}))

vi.mock('../ripgrep/bundled-ripgrep-spawn', () => ({
  spawnBundledRipgrep: (args: string[], options: unknown) =>
    spawnMock(bundledRipgrepCommandMock(), args, options)
}))

vi.mock('../wsl', () => ({
  parseWslPath: parseWslPathMock,
  toWindowsWslPath: toWindowsWslPathMock
}))

vi.mock('../ripgrep/bundled-ripgrep-path', async (importOriginal) => ({
  ...(await importOriginal<typeof BundledRipgrepPath>()),
  bundledRipgrepCommand: bundledRipgrepCommandMock
}))

vi.mock('../ipc/local-worktree-runtime-options', () => ({
  getLocalGitOptionsForRegisteredWorktree: () => ({})
}))

function search(query: string, signal?: AbortSignal, rootPath = '/repo'): Promise<SearchResult> {
  const provider = createLocalFilesystemProvider({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: authorization and git options are injected or mocked, so the store is never read.
    requireStore: () => ({}) as RuntimeStore,
    resolveAuthorizedPath: resolveAuthorizedPathMock
  })
  if (!provider.search) {
    throw new Error('local provider has no search')
  }
  return provider.search({ rootPath, query }, { signal })
}

function createMockProcess(): ChildProcess {
  const p = new EventEmitter() as unknown as ChildProcess
  ;(p as unknown as Record<string, unknown>).stdout = new EventEmitter()
  ;(
    (p as unknown as Record<string, unknown>).stdout as EventEmitter & {
      setEncoding: () => void
    }
  ).setEncoding = vi.fn()
  ;(p as unknown as Record<string, unknown>).stderr = new EventEmitter()
  ;(p as unknown as Record<string, unknown>).kill = vi.fn()
  return p
}

const BUNDLED_ERROR = "Quirky's bundled search tool (ripgrep) could not start"

async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 8; index++) {
    await Promise.resolve()
  }
}

describe('local filesystem content search', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resolveAuthorizedPathMock.mockImplementation(async (value: string) => value)
    parseWslPathMock.mockReturnValue(null)
    bundledRipgrepCommandMock.mockImplementation((options?: { wsl?: boolean }) =>
      options?.wsl ? '/bundled/linux/rg' : '/bundled/rg'
    )
  })

  it('rejects a synchronous launch failure without invoking child cleanup', async () => {
    spawnMock.mockImplementationOnce(() => {
      throw Object.assign(new Error('spawn EMFILE'), { code: 'EMFILE' })
    })
    await expect(search('needle')).rejects.toThrow('EMFILE')
  })

  it('settles and detaches when rg ignores the timeout kill', async () => {
    vi.useFakeTimers()

    try {
      const child = createMockProcess()
      spawnMock.mockReturnValue(child)

      const promise = search('ok') as Promise<{ truncated: boolean }>

      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()

      await vi.runOnlyPendingTimersAsync()

      const result = await promise
      expect(result.truncated).toBe(true)
      expect(spawnMock.mock.calls[0]?.[0]).toBe('/bundled/rg')
      expect(bundledRipgrepCommandMock).toHaveBeenCalled()
      expect(child.kill).toHaveBeenCalled()
      expect((child.stdout as unknown as EventEmitter).listenerCount('data')).toBe(0)
      expect((child.stderr as unknown as EventEmitter).listenerCount('data')).toBe(0)
      expect(child.listenerCount('error')).toBe(0)
      expect(child.listenerCount('close')).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it.each(['error-first', 'close-first'] as const)(
    'rejects with the bundled-ripgrep error when a native launch failure is %s',
    async (order) => {
      const child = createMockProcess()
      Object.defineProperty(child, 'pid', { value: undefined })
      Object.defineProperties(child, { stdout: { value: undefined }, stderr: { value: undefined } })
      spawnMock.mockReturnValue(child)

      // Why a root that exists: an ENOENT spawn failure is also what a vanished workspace looks
      // like, so this stays about the binary only while the search root is reachable.
      resolveAuthorizedPathMock.mockImplementation(async () => process.cwd())
      const promise = search('ok') as Promise<unknown>
      await flushMicrotasks()
      const error = Object.assign(new Error('spawn rg ENOENT'), { code: 'ENOENT' })
      if (order === 'error-first') {
        expect(() => child.emit('error', error)).not.toThrow()
        child.emit('close', -2, null)
      } else {
        child.emit('close', -2, null)
        expect(() => child.emit('error', error)).not.toThrow()
      }

      await expect(promise).rejects.toThrow(BUNDLED_ERROR)
      expect(spawnMock).toHaveBeenCalledTimes(1)
      expect(child.listenerCount('error')).toBe(0)
      expect(child.listenerCount('close')).toBe(0)
    }
  )

  it('rejects post-spawn errors instead of returning an empty result', async () => {
    const child = createMockProcess()
    Object.defineProperty(child, 'pid', { value: 1 })
    spawnMock.mockReturnValue(child)

    const promise = search('ok') as Promise<{ files: unknown[] }>
    await flushMicrotasks()
    child.emit('error', new Error('post-spawn failure'))

    await expect(promise).rejects.toThrow('post-spawn failure')
  })

  // Why close(97): the WSL wrapper's "cd failed" code. It is above rg's own 0/1/2, so a handler
  // that checks it after the unavailable branch reports a broken install instead.
  it('names the unreachable root when the WSL wrapper cannot enter it', async () => {
    const child = createMockProcess()
    Object.defineProperty(child, 'pid', { value: 1 })
    spawnMock.mockReturnValue(child)

    const promise = search('ok') as Promise<unknown>
    await flushMicrotasks()
    child.emit('close', 97, null)

    await expect(promise).rejects.toThrow('Search root is not reachable: /repo')
  })

  it("rejects when a native launcher exits outside ripgrep's contract", async () => {
    const child = createMockProcess()
    Object.defineProperty(child, 'pid', { value: 1 })
    spawnMock.mockReturnValue(child)

    const promise = search('ok') as Promise<unknown>
    await flushMicrotasks()
    child.emit('close', 127, null)

    await expect(promise).rejects.toThrow(BUNDLED_ERROR)
  })

  it('rejects an abort that lands before authorization completes, without spawning', async () => {
    let authorize: ((path: string) => void) | undefined
    resolveAuthorizedPathMock.mockReturnValue(
      new Promise<string>((resolve) => {
        authorize = resolve
      })
    )
    const controller = new AbortController()
    const rejection = expect(search('needle', controller.signal)).rejects.toMatchObject({
      name: 'AbortError'
    })
    controller.abort()
    authorize?.('/repo')
    await rejection
    expect(spawnMock).not.toHaveBeenCalled()
  })

  it('keeps lexical workspace result paths while executing inside its authorized canonical root', async () => {
    const child = createMockProcess()
    resolveAuthorizedPathMock.mockResolvedValue('/private/tmp/workspace')
    spawnMock.mockReturnValue(child)
    const result = search('needle', undefined, '/tmp/workspace')
    await flushMicrotasks()
    child.stdout?.emit(
      'data',
      `${JSON.stringify({
        type: 'match',
        data: {
          path: { text: './example.txt' },
          lines: { text: 'needle\n' },
          line_number: 1,
          submatches: [{ match: { text: 'needle' }, start: 0, end: 6 }]
        }
      })}\n`
    )
    child.emit('close', 0, null)
    await expect(result).resolves.toMatchObject({
      files: [{ filePath: '/tmp/workspace/example.txt', relativePath: 'example.txt' }]
    })
    expect(spawnMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(Array),
      expect.objectContaining({ cwd: '/private/tmp/workspace' })
    )
  })

  it('kills a real local search process when the caller abandons the request', async () => {
    const binary = await vi.importActual<typeof BundledRipgrepPath>(
      '../ripgrep/bundled-ripgrep-path'
    )
    const program = binary.bundledRipgrepCommand()
    expect(isAbsolute(program)).toBe(true)
    const child = spawnProcess({ program, args: ['--json', '--line-buffered', 'needle', '-'] })
    const exited = new Promise((resolve) => child.once('close', resolve))
    spawnMock.mockReturnValueOnce(child)
    const controller = new AbortController()
    const outcome = search('fixture', controller.signal).then(
      () => null,
      (error: unknown) => error
    )
    try {
      const output = new Promise((resolve, reject) => {
        child.stdout.once('data', resolve)
        child.once('error', reject)
      })
      child.stdin.write(`needle\n${'x'.repeat(65_536)}\n`)
      await output
      controller.abort()
      expect(await outcome).toMatchObject({ name: 'AbortError' })
      await exited
      expect(child.signalCode).toBe('SIGTERM')
    } finally {
      child.kill()
    }
  })
})
