import { beforeEach, expect, it, vi } from 'vitest'

const { gitStreamStdout, routeGitStatusParse, isGitStatusParseRouted } = vi.hoisted(() => ({
  gitStreamStdout: vi.fn(),
  routeGitStatusParse: vi.fn(),
  isGitStatusParseRouted: vi.fn()
}))

vi.mock('../runner', () => ({
  gitStreamStdout,
  gitOptionalLocksDisabledEnv: () => ({})
}))
vi.mock('./status-untracked-directories', () => ({
  listUntrackedDirectoryFiles: vi.fn(),
  readUntrackedScan: vi.fn()
}))
vi.mock('../../local-modules/worker-router', () => ({
  sharedWorkerRouter: () => ({
    hasActiveService: isGitStatusParseRouted,
    route: routeGitStatusParse
  })
}))

import { readStatusPorcelain } from './status-porcelain-stream'

const TEXT =
  '# branch.oid abc\n# branch.head main\n1 MM N... 100644 100644 100644 aaaa bbbb src/a.ts\n? new.txt\nu UU N... 100644 100644 100644 100644 a b c conflict.ts\n! dist/\n'

function streamChunks(chunks: string[], stoppedEarly = false) {
  gitStreamStdout.mockImplementation(async (_args, { onStdout }) => {
    for (const chunk of chunks) {
      if (onStdout(chunk)) {
        return { stoppedEarly: true }
      }
    }
    return { stoppedEarly }
  })
}

async function read(limit = 0) {
  // includeIgnored takes the single-stream branch, which skips the untracked-scan probe
  return readStatusPorcelain('/repo', { includeIgnored: true }, limit)
}

function snapshot(parser: Awaited<ReturnType<typeof read>>['parser']) {
  return {
    entries: parser.entries,
    ignoredPaths: parser.ignoredPaths,
    unmergedLines: parser.unmergedLines,
    statusRecords: parser.statusRecords,
    branch: parser.branch,
    statusLength: parser.statusLength
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  isGitStatusParseRouted.mockReturnValue(false)
})

it('parses in-process without touching the router when no routed generation is active', async () => {
  streamChunks([TEXT])
  const result = await read()
  expect(routeGitStatusParse).not.toHaveBeenCalled()
  expect(result.parser.statusLength).toBe(4)
})

it('routed parse yields the same rows as the in-process parse across split chunks', async () => {
  streamChunks([TEXT])
  const stock = await read()

  const { parseGitStatusInstalled } =
    await import('../../local-modules/services/git-status-parse-service')
  isGitStatusParseRouted.mockReturnValue(true)
  routeGitStatusParse.mockImplementation(async (_service, input) => parseGitStatusInstalled(input))
  streamChunks([TEXT.slice(0, 40), TEXT.slice(40)])
  const routed = await read()

  expect(routeGitStatusParse).toHaveBeenCalledTimes(1)
  expect(snapshot(routed.parser)).toEqual(snapshot(stock.parser))
  expect(routed.stoppedEarly).toBe(stock.stoppedEarly)
})

it('falls back to the in-process parse once when the routed worker fails', async () => {
  isGitStatusParseRouted.mockReturnValue(true)
  routeGitStatusParse.mockRejectedValue(new Error('worker failed'))
  streamChunks([TEXT])
  const result = await read()
  expect(routeGitStatusParse).toHaveBeenCalledTimes(1)
  expect(result.error).toBeUndefined()
  expect(result.parser.statusLength).toBe(4)
})

it('stops Git at the entry cap on the routed path', async () => {
  isGitStatusParseRouted.mockReturnValue(true)
  const { parseGitStatusInstalled } =
    await import('../../local-modules/services/git-status-parse-service')
  routeGitStatusParse.mockImplementation(async (_service, input) => parseGitStatusInstalled(input))
  streamChunks(['? a\n? b\n', '? c\n? d\n'])
  const result = await read(2)
  expect(result.stoppedEarly).toBe(true)
  expect(result.parser.statusLength).toBe(3)
})

it('keeps rows read before a Git failure without using the worker', async () => {
  isGitStatusParseRouted.mockReturnValue(true)
  gitStreamStdout.mockImplementation(async (_args, { onStdout }) => {
    onStdout('? a\n? b\n')
    throw new Error('git died')
  })
  const result = await read()
  expect(routeGitStatusParse).not.toHaveBeenCalled()
  expect(result.error).toBeInstanceOf(Error)
  expect(result.parser.entries.map((entry) => entry.path)).toEqual(['a', 'b'])
})
