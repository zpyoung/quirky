import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import type * as NodeFsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const raceState = vi.hoisted(() => {
  const state: { beforeLink?: (targetPath: string) => void } = {}
  return state
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFsPromises>()
  return {
    ...actual,
    link: async (...args: Parameters<typeof actual.link>) => {
      raceState.beforeLink?.(String(args[1]))
      return actual.link(...args)
    }
  }
})

import { bridgeCodexSessionsIntoAccountHome } from './codex-account-session-bridge'

const ROLLOUT = join(
  '2026',
  '07',
  '20',
  'rollout-2026-07-20T10-00-00-019a0000-0000-7000-8000-00000000000a.jsonl'
)
let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'codex-bridge-dangling-'))
  const source = join(root, 'account', 'sessions', ROLLOUT)
  mkdirSync(join(source, '..'), { recursive: true })
  writeFileSync(source, 'session\n')
})

afterEach(() => {
  raceState.beforeLink = undefined
  rmSync(root, { recursive: true, force: true })
})

it('does not count a dangling link another writer made after the listing as bridged', async () => {
  raceState.beforeLink = (targetPath) => symlinkSync(join(root, 'missing.jsonl'), targetPath)

  const summary = await bridgeCodexSessionsIntoAccountHome({
    targetCodexHomePath: join(root, 'codex'),
    sourceCodexHomePaths: [join(root, 'account')]
  })

  expect(summary).toMatchObject({ scannedFiles: 1, linkedFiles: 0 })
  expect(summary.bridgedThreads.size).toBe(0)
})
