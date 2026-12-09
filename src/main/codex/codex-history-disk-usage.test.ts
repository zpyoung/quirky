import { link, lstat, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { measureCodexHistoryDiskUsage } from './codex-history-disk-usage'

it('counts allocated blocks once across hard links, skips symlinks, and includes archived rollouts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'quirky-codex-history-'))
  try {
    const sessions = join(root, 'sessions')
    const archived = join(root, 'archived_sessions')
    await mkdir(sessions)
    await mkdir(archived)
    const activeRollout = join(sessions, 'rollout-active.jsonl')
    const archivedRollout = join(archived, 'rollout-old.jsonl.zst')
    const unrelated = join(root, 'rollout-unrelated.jsonl')
    await writeFile(activeRollout, 'active')
    await writeFile(archivedRollout, 'archived')
    await writeFile(unrelated, 'unrelated')
    await link(activeRollout, join(archived, 'rollout-active-alias.jsonl'))
    await symlink(unrelated, join(sessions, 'rollout-link.jsonl'))
    await writeFile(join(sessions, 'metadata.jsonl'), 'metadata')
    const alias = join(root, 'same-home')
    await symlink(root, alias)
    const bytes =
      ((await lstat(activeRollout)).blocks + (await lstat(archivedRollout)).blocks) * 512
    await expect(measureCodexHistoryDiskUsage([root, alias])).resolves.toEqual({
      bytes,
      complete: true
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
