import { link, mkdir, mkdtemp, rm, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AiVaultScanProgress, AiVaultScanWork } from '../../shared/ai-vault-scan-progress'
import {
  localAiVaultScanProgress,
  onLocalAiVaultScanProgress,
  requestLocalAiVaultScan,
  resetLocalAiVaultScanProgressForTests,
  startLocalAiVaultScanProgress
} from './ai-vault-local-scan-progress'
import * as parseCache from './session-scanner-parse-cache'
import { aiVaultScanWork, trackAiVaultScanProgress } from './ai-vault-scan-progress'
import { writeOpenCodeSqliteDatabase } from './session-scanner-opencode-sqlite-fixture'
import { scanAiVaultSessions } from './session-scanner'
import { resetSessionParseCacheForTests } from './session-scanner-parse-cache'
import { AiVaultScannerServiceClient } from './session-scanner-service-client'
import {
  AiVaultServiceTestChild,
  aiVaultServiceRequestId,
  readyAiVaultServiceChild
} from './session-scanner-service-test-child'
import { isolatedScanRoots, writeJsonlFile } from './session-scanner-test-fixtures'

// Source fixtures exercise the real SQLite readers without a packaged worker bundle.
vi.mock('./session-scanner-opencode-sqlite-worker-spawn', async () => {
  const { listOpenCodeSqliteSessions } = await import('./session-scanner-opencode-sqlite-list')
  const { listOpenCode2SqliteSessions } = await import('./session-scanner-opencode2-sqlite-list')
  const { parseOpenCodeSqliteSession } = await import('./session-scanner-opencode-sqlite')
  return {
    listOpenCode2SqliteSessionsViaWorker: listOpenCode2SqliteSessions,
    listOpenCodeSqliteSessionsViaWorker: listOpenCodeSqliteSessions,
    listZcodeSqliteSessionsViaWorker: (args: Parameters<typeof listOpenCodeSqliteSessions>[0]) =>
      listOpenCodeSqliteSessions({ ...args, agent: 'zcode' }),
    parseOpenCodeSqliteSessionViaWorker: parseOpenCodeSqliteSession
  }
})

let tempRoot: string | null = null

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  resetSessionParseCacheForTests()
  resetLocalAiVaultScanProgressForTests()
  if (tempRoot) {
    await rm(tempRoot, { recursive: true, force: true })
    tempRoot = null
  }
})

/** Runs a real scan in this process the way the scanner child does, keeping every report. */
async function scanInChild(
  limit = 20
): Promise<{ reports: AiVaultScanWork[]; final: AiVaultScanWork }> {
  tempRoot = await mkdtemp(join(tmpdir(), 'quirky-scan-strip-'))
  const roots = isolatedScanRoots(tempRoot)
  for (const [index, name] of ['a', 'b', 'c'].entries()) {
    const path = join(roots.claudeProjectsDir, 'project', `${name}.jsonl`)
    await writeJsonlFile(path, [
      {
        type: 'user',
        sessionId: name,
        timestamp: '2026-05-01T10:00:00.000Z',
        cwd: '/tmp/claude',
        message: { role: 'user', content: `ask ${name}` }
      }
    ])
    await utimes(path, 1_000 + index, 1_000 + index)
  }
  // A second path to one transcript, as Codex homes and linked profiles produce: still one file.
  await mkdir(join(roots.claudeProjectsDir, 'linked'))
  await link(
    join(roots.claudeProjectsDir, 'project', 'a.jsonl'),
    join(roots.claudeProjectsDir, 'linked', 'a.jsonl')
  )
  const signal = new AbortController().signal
  const reports: AiVaultScanWork[] = []
  let now = 0
  trackAiVaultScanProgress(
    signal,
    (work) => reports.push(work),
    () => (now += 1_000)
  )
  await scanAiVaultSessions({ ...roots, platform: 'darwin', limit, signal })
  return { reports, final: aiVaultScanWork(signal)! }
}

function startScan(): {
  child: AiVaultServiceTestChild
  client: AiVaultScannerServiceClient
  scan: Promise<{ work: AiVaultScanWork | null }>
  published: (AiVaultScanProgress | null)[]
} {
  const child = new AiVaultServiceTestChild()
  const client = new AiVaultScannerServiceClient({
    processFactory: () => child.asChildProcess(),
    init: () => ({ sessionParseCache: null, sessionSearch: null })
  })
  const published: (AiVaultScanProgress | null)[] = []
  onLocalAiVaultScanProgress(({ progress }) => published.push(progress))
  const scan = requestLocalAiVaultScan(
    (listener) =>
      client.request<{ work: AiVaultScanWork | null }>(
        { type: 'request', operation: 'scan', options: {} },
        undefined,
        listener
      ),
    { now: () => 5_000 }
  )
  return { child, client, scan, published }
}

describe('Session History scan progress, scanner child to window', () => {
  it('counts distinct files while walking, then reads, and publishes the finished totals', async () => {
    const { reports, final } = await scanInChild()
    expect(reports.some((work) => work.stage === 'finding')).toBe(true)
    expect(final).toEqual({
      stage: 'reading',
      agents: [
        {
          agent: 'claude',
          files: 3,
          databases: 0,
          walking: false,
          read: { done: 4, total: 4, skipped: 0 }
        }
      ],
      read: { done: 4, total: 4, skipped: 0 }
    })

    const { child, scan, published } = startScan()
    readyAiVaultServiceChild(child)
    await vi.waitFor(() => expect(localAiVaultScanProgress('')?.stage).toBe('finding'))
    const id = aiVaultServiceRequestId(child, 'scan')
    child.emit('message', { type: 'progress', id, work: reports[0] })
    child.emit('message', {
      type: 'result',
      id,
      operation: 'scan',
      value: { result: { sessions: [], issues: [], scannedAt: '' }, durationMs: 1, work: final }
    })
    await scan

    expect(published.map((progress) => progress?.stage ?? null)).toEqual([
      'finding',
      reports[0]!.stage,
      'finished'
    ])
    expect(localAiVaultScanProgress('')).toEqual({
      ...final,
      scanId: '',
      stage: 'finished',
      startedAt: 5_000,
      settledAt: 5_000
    })
  })

  it('reaches its total when the first pass stops before reading every file it planned', async () => {
    // The newest file fills a limit of 1, so the pass never reads the older ones it announced.
    const { reports, final } = await scanInChild(1)
    expect(final.read).toEqual({ done: 1, total: 2, skipped: 1 })
    expect(
      reports.filter((work) => work.stage === 'reading').every((work) => work.read.total === 2)
    ).toBe(true)
  })

  it('keeps a replacement entry when the scan it replaced fails late', () => {
    const earlier = startLocalAiVaultScanProgress('scope', 'earlier', () => 500)
    earlier.finish(null)
    const old = startLocalAiVaultScanProgress('scope', 'old', () => 1_000)
    const replacement = startLocalAiVaultScanProgress('scope', 'replacement', () => 2_000)
    old.fail()
    expect(localAiVaultScanProgress('scope')).toMatchObject({ stage: 'finding', startedAt: 2_000 })

    // A failed refresh puts back the last finished scan rather than leaving the key empty.
    replacement.fail()
    expect(localAiVaultScanProgress('scope')).toMatchObject({
      scanId: 'earlier',
      stage: 'finished'
    })
  })

  it('settles unfinished work when an interactive timeout retires the shared scanner', async () => {
    vi.useFakeTimers()
    const { child, client, scan } = startScan()
    const rejectedScan = scan.catch((error: Error) => error)
    const interactive = client.request({
      type: 'request',
      operation: 'subagents',
      request: { agent: 'claude', parentFilePath: '/tmp/parent.jsonl' }
    })
    const rejectedInteractive = interactive.catch((error: Error) => error)
    readyAiVaultServiceChild(child)
    await vi.advanceTimersByTimeAsync(0)
    child.emit('message', {
      type: 'progress',
      id: aiVaultServiceRequestId(child, 'scan'),
      work: { stage: 'finding', agents: [], read: { done: 0, total: 0 } }
    })
    await vi.advanceTimersByTimeAsync(15_000)

    expect(await rejectedInteractive).toBeInstanceOf(Error)
    expect(await rejectedScan).toBeInstanceOf(Error)
    expect(localAiVaultScanProgress('')).toMatchObject({ stage: 'finding', settledAt: 5_000 })
    const retry = startLocalAiVaultScanProgress('', 'retry', () => 6_000)
    retry.work({ stage: 'reading', agents: [], read: { done: 1, total: 2 } })
    retry.fail()
    expect(localAiVaultScanProgress('')).toMatchObject({
      scanId: 'retry',
      stage: 'reading',
      settledAt: 6_000,
      read: { done: 1, total: 2 }
    })
    client.dispose()
  })
})

it.each([false, true])(
  'counts repeated global visits and database sessions once (scoped=%s)',
  async (scoped) => {
    tempRoot = await mkdtemp(join(tmpdir(), 'quirky-scan-repeat-'))
    const roots = isolatedScanRoots(tempRoot)
    await writeJsonlFile(join(roots.droidSessionsDir, 'same.jsonl'), [
      { type: 'session_start', id: 'same', cwd: '/repo', timestamp: '2026-10-19T00:00:00Z' },
      { type: 'message', message: { role: 'user', content: 'Generated' } }
    ])
    const database = join(tempRoot, 'opencode.db')
    writeOpenCodeSqliteDatabase(database, [
      { id: 'db-session', directory: '/repo', turns: [{ role: 'user', parts: ['Generated'] }] }
    ])
    const listed = vi.spyOn(parseCache, 'parseListedSessionFile')
    const signal = new AbortController().signal
    const reports: AiVaultScanWork[] = []
    let pendingAfterParses = false
    let now = 0
    const stop = trackAiVaultScanProgress(
      signal,
      (work) => {
        reports.push(work)
        if (listed.mock.calls.length === 3 && work.stage === 'reading' && work.read.done === 0) {
          pendingAfterParses = true
        }
      },
      () => (now += 1000)
    )
    try {
      const result = await scanAiVaultSessions({
        ...roots,
        droidProjectsDir: roots.droidSessionsDir,
        opencodeDbPaths: [database],
        scopePaths: scoped ? ['/repo'] : [],
        signal,
        limit: 20,
        platform: 'darwin'
      })
      expect(result.sessions.map((row) => row.sessionId).sort()).toEqual(
        scoped ? ['db-session', 'same'] : ['db-session', 'same', 'same']
      )
      expect(listed.mock.calls.filter(([candidate]) => candidate.agent === 'droid')).toHaveLength(2)
      expect(aiVaultScanWork(signal)?.read).toEqual({ done: 2, total: 2, skipped: 0 })
      if (scoped) {
        expect(pendingAfterParses).toBe(true)
      }
      expect(
        reports.filter((work) => work.stage === 'reading').every((work) => work.read.total === 2)
      ).toBe(true)
      expect(
        aiVaultScanWork(signal)?.agents.find((agent) => agent.agent === 'opencode')?.read
      ).toEqual({ done: 1, total: 1, skipped: 0 })
    } finally {
      stop()
    }
  }
)

it('does not settle a batch interrupted during its real parser invocation', async () => {
  tempRoot = await mkdtemp(join(tmpdir(), 'quirky-scan-abort-'))
  const roots = isolatedScanRoots(tempRoot)
  await writeJsonlFile(join(roots.claudeProjectsDir, 'project', 'a.jsonl'), [
    { type: 'user', sessionId: 'a', message: { role: 'user', content: 'Generated' } }
  ])
  const controller = new AbortController()
  const original = parseCache.parseListedSessionFile
  vi.spyOn(parseCache, 'parseListedSessionFile').mockImplementation(async (...args) => {
    const result = await original(...args)
    controller.abort()
    return result
  })
  const stop = trackAiVaultScanProgress(controller.signal, () => undefined)
  try {
    await expect(
      scanAiVaultSessions({ ...roots, signal: controller.signal })
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(aiVaultScanWork(controller.signal)?.read).toEqual({ done: 0, total: 1, skipped: 0 })
  } finally {
    stop()
  }
})
