import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { getGitBlame } from './git-blame'

it('blames the stored lines, reuses an unchanged HEAD, and reattributes after commit', async () => {
  const repo = await mkdtemp(join(tmpdir(), 'quirky-blame-'))
  const git = (args: string[]): string =>
    execFileSync('git', args, {
      cwd: repo,
      encoding: 'utf8',
      stdio: 'pipe',
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' }
    }).trim()
  try {
    git(['init', '-q'])
    git(['config', 'user.email', 'author@example.com'])
    git(['config', 'user.name', 'Fixture Author'])
    git(['config', 'commit.gpgSign', 'false'])
    await mkdir(join(repo, 'dir'))
    const file = 'dir/[literal].txt'
    await writeFile(join(repo, file), 'one\ntwo\n')
    git(['--literal-pathspecs', 'add', '--', file])
    git(['commit', '-qm', 'Initial commit'])
    const firstHead = git(['rev-parse', 'HEAD'])
    await writeFile(join(repo, file), 'one\nchanged\n')

    expect(await getGitBlame(repo, file, {})).toMatchObject({
      kind: 'ready',
      headOid: firstHead,
      headText: 'one\ntwo\n',
      ranges: [1, 2, 0],
      commits: [{ oid: firstHead, author: 'Fixture Author', summary: 'Initial commit' }]
    })
    expect(await getGitBlame(repo, file, {}, firstHead)).toEqual({ kind: 'unchanged' })
    expect(await getGitBlame(repo, 'missing.txt', {})).toEqual({ kind: 'untracked' })

    git(['commit', '-qam', 'Reattribute second line'])
    expect(await getGitBlame(repo, file, {}, firstHead)).toMatchObject({
      kind: 'ready',
      headOid: git(['rev-parse', 'HEAD']),
      headText: 'one\nchanged\n'
    })
    expect(await getGitBlame(join(repo, 'dir'), '[literal].txt', {})).toEqual({
      kind: 'unavailable'
    })
  } finally {
    await rm(repo, { recursive: true, force: true })
  }
})
