import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { gitExecFileAsync } from './git/runner'
import { readWorktreeAtRiskLocalFiles } from './worktree-at-risk-local-files'

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'quirky-ignored-notes-')))
  roots.push(root)
  const main = join(root, 'main')
  const checkout = join(root, 'checkout')
  await gitExecFileAsync(['init', '--quiet', main], { cwd: root })
  await writeFile(join(main, '.gitignore'), '.memsearch/\nnode_modules/\n')
  await gitExecFileAsync(['add', '.gitignore'], { cwd: main })
  await gitExecFileAsync(
    [
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '--quiet',
      '-m',
      'initial'
    ],
    { cwd: main }
  )
  await gitExecFileAsync(['worktree', 'add', '--detach', checkout], { cwd: main })
  await mkdir(join(checkout, 'node_modules'))
  await writeFile(join(checkout, 'node_modules', 'installed.txt'), 'keep until removal')
  return { main, checkout }
}

describe('ignored files checked without preparing a worktree for deletion', () => {
  it('finds unique .memsearch notes while leaving installed packages untouched', async () => {
    const { main, checkout } = await fixture()
    await mkdir(join(checkout, '.memsearch'))
    await writeFile(join(checkout, '.memsearch', 'notes.md'), 'only copy of my notes')
    const files = await readWorktreeAtRiskLocalFiles({
      worktreePath: checkout,
      mainCheckoutPath: main
    })
    expect(files).toMatchObject({ count: 1, paths: ['.memsearch/'], complete: true })
    expect(await readFile(join(checkout, '.memsearch', 'notes.md'), 'utf8')).toBe(
      'only copy of my notes'
    )
    expect(await readFile(join(checkout, 'node_modules', 'installed.txt'), 'utf8')).toBe(
      'keep until removal'
    )
  })

  it('reads ignored notes again rather than trusting an earlier lossless check', async () => {
    const { main, checkout } = await fixture()
    const check = () =>
      readWorktreeAtRiskLocalFiles({
        worktreePath: checkout,
        mainCheckoutPath: main
      })
    expect(await check()).toMatchObject({ count: 0, complete: true })
    await mkdir(join(checkout, '.memsearch'))
    await writeFile(join(checkout, '.memsearch', 'notes.md'), 'new notes after approval')
    expect(await check()).toMatchObject({ count: 1, paths: ['.memsearch/'], complete: true })
    expect(await readFile(join(checkout, 'node_modules', 'installed.txt'), 'utf8')).toBe(
      'keep until removal'
    )
  })
})
