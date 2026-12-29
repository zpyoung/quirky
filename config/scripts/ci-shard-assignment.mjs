import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export const compareIds = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

export function rankFilesByDuration(files, timings, overheadMs = 0) {
  const known = Object.values(timings).filter((value) => Number.isFinite(value) && value > 0)
  known.sort((a, b) => a - b)
  const fallbackMs = known[Math.floor(known.length / 2)] ?? 1000
  const weighted = files.map((file) => ({
    file,
    durationMs:
      (Number.isFinite(timings[file]) && timings[file] > 0 ? timings[file] : fallbackMs) +
      overheadMs
  }))
  weighted.sort((a, b) => b.durationMs - a.durationMs || compareIds(a.file, b.file))
  return { weighted, fallbackMs }
}

export function balanceFiles(files, count, timings, overheadMs = 0) {
  if (!Number.isInteger(count) || count < 1) {
    throw new Error('Invalid shard count')
  }
  if (new Set(files).size !== files.length) {
    throw new Error('Duplicate discovered file')
  }
  const { weighted, fallbackMs } = rankFilesByDuration(files, timings, overheadMs)
  const shards = Array.from({ length: count }, () => ({ files: [], durationMs: 0 }))
  for (const entry of weighted) {
    const target = shards.reduce((best, shard) =>
      shard.durationMs < best.durationMs ||
      (shard.durationMs === best.durationMs && shard.files.length < best.files.length)
        ? shard
        : best
    )
    target.files.push(entry.file)
    target.durationMs += entry.durationMs
  }
  for (const shard of shards) {
    shard.files.sort(compareIds)
  }
  const assigned = shards.flatMap((shard) => shard.files).sort(compareIds)
  if (JSON.stringify(assigned) !== JSON.stringify([...files].sort(compareIds))) {
    throw new Error('Shard coverage differs from discovery')
  }
  return { algorithm: 'file-lpt-v1', fallbackMs, overheadMs, shards }
}

// Separate checkout scans and process races from the long-running ordinary jobs.
export const integrationFiles = new Set([
  'config/scripts/pr-unit-support-routing.test.mjs',
  'config/scripts/verify-packaged-daemon-entry.test.mjs',
  'src/main/ssh/ssh-remote-commands.test.ts',
  'src/main/ipc/native-chat.test.ts',
  'src/main/ipc/worktree-git-status-attribution-real-git.test.ts',
  'src/main/native-chat/agent-session-wire/structured-agent-session-queued-target.test.ts',
  'src/main/managed-server/install/remote-node-runtime-host-download.test.ts',
  'src/main/runtime/tui-idle-name-only-real-pty.integration.test.ts'
])

export function integrationGroup(files, count) {
  if (count < 2) {
    return []
  }
  const group = files.filter((file) => integrationFiles.has(file))
  return files.length - group.length >= count - 1 ? group : []
}

export function balanceUnitFiles(files, count, timings, overheadMs) {
  const integration = integrationGroup(files, count)
  if (!integration.length) {
    return balanceFiles(files, count, timings, overheadMs)
  }
  const ordinary = files.filter((file) => !integrationFiles.has(file))
  const result = balanceFiles(ordinary, count - 1, timings, overheadMs)
  const [independent] = balanceFiles(integration, 1, timings, overheadMs).shards
  return {
    ...result,
    algorithm: 'unit-lpt-integration-v1',
    shards: [independent, ...result.shards]
  }
}

export function readTimingBaseline(suite, weightsPath) {
  const bytes = readFileSync(
    weightsPath || new URL('./ci-shard-timings.json', import.meta.url),
    'utf8'
  )
  const baseline = JSON.parse(bytes)
  return {
    ...(weightsPath ? baseline : baseline[suite]),
    baselineSha256: createHash('sha256').update(bytes).digest('hex')
  }
}

export function writeAssignment(path, assignment) {
  mkdirSync(dirname(path), { recursive: true })
  const bytes = `${JSON.stringify(
    {
      sourceSha: process.env.QUIRKY_SHARD_SOURCE_SHA ?? process.env.GITHUB_SHA ?? null,
      runId: process.env.GITHUB_RUN_ID ?? null,
      runAttempt: process.env.GITHUB_RUN_ATTEMPT ?? null,
      ...assignment
    },
    null,
    2
  )}\n`
  writeFileSync(path, bytes)
  return bytes
}
