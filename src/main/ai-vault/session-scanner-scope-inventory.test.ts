import { mkdtemp, rm, utimes } from 'node:fs/promises'
import type * as NodeFsPromises from 'node:fs/promises'
import { PassThrough } from 'node:stream'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { AiVaultScanIssue } from '../../shared/ai-vault-types'
import * as transcriptFs from '../native-chat/transcript-fs-access'
import { aiVaultScanWork, trackAiVaultScanProgress } from './ai-vault-scan-progress'
import { recordSessionScanIssue } from './session-scan-issues'
import { CLAUDE_CWD_BUCKET_LAYOUT, PI_CWD_BUCKET_LAYOUT } from './session-cwd-bucket-layouts'
import { inventoryCwdBucketFiles, selectCwdBucketFiles } from './session-scanner-scope-inventory'
import { writeJsonlFile } from './session-scanner-test-fixtures'

const fsOverrides = vi.hoisted((): { entryOrder: string[]; failStat: boolean } => ({
  entryOrder: [],
  failStat: false
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFsPromises>()
  return {
    ...actual,
    readdir: async (path: string, options: { withFileTypes: true }) =>
      (await actual.readdir(path, options)).sort(
        (left, right) =>
          fsOverrides.entryOrder.indexOf(join(path, left.name)) -
          fsOverrides.entryOrder.indexOf(join(path, right.name))
      ),
    stat: async (path: string) => {
      if (fsOverrides.failStat) {
        throw new Error('Generated stat failure')
      }
      return actual.stat(path)
    }
  }
})

let root: string | null = null

afterEach(async () => {
  vi.restoreAllMocks()
  fsOverrides.entryOrder = []
  fsOverrides.failStat = false
  if (root) {
    await rm(root, { recursive: true, force: true })
  }
})

it('replays tied selection, winner exclusion and evicted paths in original root order', async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-bucket-replay-'))
  const paths = ['b', 'a', 'c', 'winner'].map((name) => join(root!, '--repo--', `${name}.jsonl`))
  for (const [index, path] of paths.entries()) {
    await writeJsonlFile(path, [{ type: 'session', cwd: '/repo' }])
    await utimes(path, index < 2 ? 1 : 2, index < 2 ? 1 : 2)
  }
  fsOverrides.entryOrder = paths
  const opened = vi.spyOn(transcriptFs, 'openTranscriptReadStream')
  const inventory = await inventoryCwdBucketFiles(PI_CWD_BUCKET_LAYOUT, {
    rootDirs: [root, root],
    scopePaths: ['/repo'],
    limit: 1
  })
  expect(opened).not.toHaveBeenCalled()
  const selected = await selectCwdBucketFiles(inventory, {
    scopePaths: ['/repo'],
    limit: 1,
    excludedFilePaths: new Set([paths[3]]),
    issues: []
  })
  expect(selected.map((file) => file.path)).toEqual([paths[2]])
  expect(opened.mock.calls.map(([path]) => path)).toEqual([
    paths[0],
    paths[1],
    paths[2],
    paths[0],
    paths[1]
  ])
})

it('reports a stat failure after global errors under the issue cap', async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-bucket-issues-'))
  const path = join(root, '--repo--', 'a.jsonl')
  await writeJsonlFile(path, [{ type: 'session', cwd: '/repo' }])
  const inventory = await inventoryCwdBucketFiles(PI_CWD_BUCKET_LAYOUT, {
    rootDirs: [root],
    scopePaths: ['/repo'],
    limit: 1
  })
  fsOverrides.failStat = true
  const issues: AiVaultScanIssue[] = []
  for (let index = 0; index < 499; index++) {
    recordSessionScanIssue(issues, {
      agent: 'codex',
      path: String(index),
      message: 'Generated global failure'
    })
  }
  const expected = [...issues]
  recordSessionScanIssue(expected, { agent: 'pi', path, message: 'Generated stat failure' })
  await selectCwdBucketFiles(inventory, {
    scopePaths: ['/repo'],
    limit: 1,
    excludedFilePaths: new Set(),
    issues
  })
  expect(issues).toEqual(expected)
})

it('closes representative streams and inventory sources on cancellation before reading', async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-bucket-abort-'))
  await writeJsonlFile(join(root, '-repo', 'a.jsonl'), [{ cwd: '/repo' }])
  const controller = new AbortController()
  const input = new PassThrough()
  vi.spyOn(transcriptFs, 'openTranscriptReadStream').mockImplementation(() => {
    controller.abort()
    return input
  })
  const stop = trackAiVaultScanProgress(controller.signal, () => undefined)
  try {
    await expect(
      inventoryCwdBucketFiles(CLAUDE_CWD_BUCKET_LAYOUT, {
        rootDirs: [root],
        scopePaths: ['/repo'],
        limit: 1,
        signal: controller.signal
      })
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(input.destroyed).toBe(true)
    expect(aiVaultScanWork(controller.signal)).toMatchObject({
      stage: 'finding',
      agents: [],
      read: { done: 0, total: 0 }
    })
  } finally {
    stop()
  }
})
