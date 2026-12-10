import { lstat, opendir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import type { CodexHistoryDiskUsage } from '../../shared/codex-history-disk-usage'
import { isDefinitiveAbsence } from '../../shared/definitive-filesystem-absence'
import { getCodexAccountHomes } from './codex-account-home-discovery'
import { getSystemCodexHomePath, resolveQuirkyManagedCodexHomePath } from './codex-home-paths'

const HISTORY_DIRECTORIES = ['sessions', 'archived_sessions']
const ROLLOUT_NAME = /^rollout-.*\.jsonl(?:\.zst)?$/
const ENTRY_LIMIT = 100_000
const TIME_LIMIT_MS = 10_000
const MAX_DEPTH = 32
const REUSE_MS = 5_000

export async function measureCodexHistoryDiskUsage(
  homes: readonly string[]
): Promise<CodexHistoryDiskUsage> {
  const usage: CodexHistoryDiskUsage = { bytes: 0, complete: true }
  const seenLinkedFiles = new Set<string>()
  const deadline = performance.now() + TIME_LIMIT_MS
  let visited = 0
  const withinBudget = (): boolean => ++visited <= ENTRY_LIMIT && performance.now() < deadline

  async function visit(directory: string, depth: number): Promise<boolean> {
    if (depth > MAX_DEPTH) {
      usage.complete = false
      return true
    }
    try {
      if (!(await lstat(directory)).isDirectory()) {
        usage.complete = false
        return true
      }
      for await (const entry of await opendir(directory)) {
        if (!withinBudget()) {
          return false
        }
        const path = join(directory, entry.name)
        if (entry.isDirectory()) {
          if (!(await visit(path, depth + 1))) {
            return false
          }
        } else if (entry.isFile() && ROLLOUT_NAME.test(entry.name)) {
          const stats = await lstat(path, { bigint: true }).catch((error: unknown) => {
            if (!isDefinitiveAbsence(error)) {
              usage.complete = false
            }
            return null
          })
          if (!stats?.isFile()) {
            continue
          }
          if (stats.nlink > 1n) {
            const inode = `${stats.dev}:${stats.ino}`
            if (seenLinkedFiles.has(inode)) {
              continue
            }
            seenLinkedFiles.add(inode)
          }
          usage.bytes += Number(stats.blocks) * 512
        }
      }
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        usage.complete = false
      }
    }
    return true
  }

  const visitedHomes = new Set<string>()
  for (const home of homes) {
    if (!withinBudget()) {
      return { ...usage, complete: false }
    }
    const physicalHome = await realpath(home).catch((error: unknown) => {
      if (!isDefinitiveAbsence(error)) {
        usage.complete = false
      }
      return null
    })
    if (physicalHome === null || visitedHomes.has(physicalHome)) {
      continue
    }
    visitedHomes.add(physicalHome)
    for (const name of HISTORY_DIRECTORIES) {
      if (!withinBudget() || !(await visit(join(physicalHome, name), 0))) {
        return { ...usage, complete: false }
      }
    }
  }
  return usage
}

let cached: { source: string | undefined; until: number; usage: CodexHistoryDiskUsage } | undefined
let pending: Promise<CodexHistoryDiskUsage> | undefined

export async function readHostCodexHistoryDiskUsage(
  source: string | undefined
): Promise<CodexHistoryDiskUsage> {
  if (cached && cached.source === source && cached.until > Date.now()) {
    return cached.usage
  }
  if (pending) {
    await pending
    return readHostCodexHistoryDiskUsage(source)
  }
  const homes = [
    getSystemCodexHomePath(),
    resolveQuirkyManagedCodexHomePath(),
    ...getCodexAccountHomes()
  ]
  if (source) {
    homes.push(source)
  }
  pending = measureCodexHistoryDiskUsage(homes)
  try {
    const usage = await pending
    cached = { source, until: Date.now() + REUSE_MS, usage }
    return usage
  } finally {
    pending = undefined
  }
}
