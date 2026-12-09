import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { getGitGraphPage } from './git-graph'

it('continues the same graph order and ref labels after the live refs move', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'quirky-graph-page-'))
  const git = (args: string[], input?: string): string =>
    execFileSync('git', args, {
      cwd,
      input,
      encoding: 'utf8',
      stdio: 'pipe',
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' }
    }).trim()
  try {
    git(['init', '-q'])
    git(['symbolic-ref', 'HEAD', 'refs/heads/main'])
    const commits = Array.from(
      { length: 85 },
      (_, index) =>
        `commit refs/heads/main\ncommitter Fixture <author@example.invalid> ${1700000000 + index} +0000\ndata <<END\ncommit ${index}\nEND\n\n`
    ).join('')
    git(['fast-import', '--quiet'], commits)
    const order = git(['rev-list', '--topo-order', 'HEAD']).split('\n')
    const oldest = order.at(-1)!
    git(['tag', 'moving-tag', oldest])

    const first = await getGitGraphPage(cwd, {})
    expect(first.items.map((item) => item.id)).toEqual(order.slice(0, 80))
    expect(first.currentRef?.revision).toBe(order[0])
    if (!first.nextCursor) {
      throw new Error('Expected a continuation cursor')
    }
    git(['tag', '-f', 'moving-tag', 'HEAD'])
    git([
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=author@example.invalid',
      '-c',
      'commit.gpgSign=false',
      'commit',
      '--allow-empty',
      '-qm',
      'new tip'
    ])
    await expect(
      getGitGraphPage(cwd, { ref: 'refs/heads/main', cursor: first.nextCursor })
    ).rejects.toThrow('snapshot expired')

    const second = await getGitGraphPage(cwd, { cursor: first.nextCursor })
    expect(second.items.map((item) => item.id)).toEqual(order.slice(80))
    expect(second.items.at(-1)?.references?.map((ref) => ref.id)).toContain('refs/tags/moving-tag')
    expect(second.currentRef?.revision).toBe(order[0])
    expect(second.nextCursor).toBeNull()
    const refreshed = await getGitGraphPage(cwd, {})
    expect(refreshed.items[0]?.subject).toBe('new tip')
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
})
