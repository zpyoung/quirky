import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { gitExecFileAsync } from './git/runner'
import { isRegenerableEntry, isRegenerablePath } from './regenerable-local-paths'
import { readWorktreeAtRiskLocalFiles } from './worktree-at-risk-local-files'

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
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

const HUSKY_FILES = [
  '.gitignore',
  'h',
  'husky.sh',
  'applypatch-msg',
  'commit-msg',
  'post-applypatch',
  'post-checkout',
  'post-commit',
  'post-merge',
  'post-rewrite',
  'pre-applypatch',
  'pre-auto-gc',
  'pre-commit',
  'pre-merge-commit',
  'pre-push',
  'pre-rebase',
  'prepare-commit-msg'
]

let root: string
let worktreePath: string
let mainCheckoutPath: string

async function put(relativePath: string, content = 'local work\n'): Promise<void> {
  const file = join(worktreePath, relativePath)
  await mkdir(join(file, '..'), { recursive: true })
  await writeFile(file, content)
}

async function installHusky(): Promise<void> {
  for (const name of HUSKY_FILES) {
    await put(`.husky/_/${name}`, name === '.gitignore' ? '*' : '#!/usr/bin/env sh\n')
  }
}

describe('ignored files in finished Pando worktrees', () => {
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'quirky-husky-cleanup-'))
    worktreePath = join(root, 'workday-pando', 'empty-list-hint')
    mainCheckoutPath = join(root, 'main')
    await mkdir(worktreePath, { recursive: true })
    await mkdir(mainCheckoutPath)
    execFileSync('git', ['init', '--quiet'], { cwd: worktreePath })
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('does not keep empty-list-hint for "Local files Git does not save would be lost: .husky/_/"', async () => {
    await installHusky()
    for (const main of [mainCheckoutPath, null]) {
      expect(
        await readWorktreeAtRiskLocalFiles({ worktreePath, mainCheckoutPath: main })
      ).toMatchObject({
        count: 0,
        paths: [],
        complete: true
      })
    }
  })

  it.each(['my-notes.md', '.env', 'my-notes.log', 'pre-commit/notes.md'])(
    'keeps and names unexpected Husky content: %s',
    async (name) => {
      await installHusky()
      if (name.includes('/')) {
        await rm(join(worktreePath, '.husky/_/pre-commit'))
      }
      await put(`.husky/_/${name}`)
      const result = await readWorktreeAtRiskLocalFiles({ worktreePath, mainCheckoutPath })
      expect(result.complete).toBe(true)
      expect(result.count).toBe(1)
      expect(result.paths).toEqual([`.husky/_/${name}`])
    }
  )

  it('names an unexpected nested file even when Git cannot collapse the whole generated folder', async () => {
    await installHusky()
    execFileSync('git', ['add', '--force', '.husky/_/h'], { cwd: worktreePath })
    await put('.husky/_/private/my-notes.md')
    expect(await readWorktreeAtRiskLocalFiles({ worktreePath, mainCheckoutPath })).toMatchObject({
      paths: ['.husky/_/private/my-notes.md'],
      complete: true
    })
  })

  it.each(['my-notes.log', 'dist/notes.md'])(
    'protects %s even when Git collapses .husky/ and the generated files have main-checkout copies',
    async (name) => {
      await installHusky()
      await put('.gitignore', '.husky/\n')
      await put(`.husky/_/${name}`)
      await mkdir(join(mainCheckoutPath, '.husky/_'), { recursive: true })
      for (const file of HUSKY_FILES) {
        await writeFile(
          join(mainCheckoutPath, '.husky/_', file),
          file === '.gitignore' ? '*' : '#!/usr/bin/env sh\n'
        )
      }
      expect(await readWorktreeAtRiskLocalFiles({ worktreePath, mainCheckoutPath })).toMatchObject({
        paths: [`.husky/_/${name}`],
        complete: true
      })
    }
  )

  it('keeps custom Husky files even if another checkout has a copy', async () => {
    await installHusky()
    await put('.husky/_/my-notes.md')
    await mkdir(join(mainCheckoutPath, '.husky/_'), { recursive: true })
    await writeFile(join(mainCheckoutPath, '.husky/_/my-notes.md'), 'local work\n')
    expect(await readWorktreeAtRiskLocalFiles({ worktreePath, mainCheckoutPath })).toMatchObject({
      paths: ['.husky/_/my-notes.md'],
      complete: true
    })
  })

  it('still keeps changelog-and-help for .memsearch/ notes and .env files', async () => {
    await installHusky()
    await put('.gitignore', '.memsearch/\n.env\nnode_modules/\n')
    await put('.memsearch/notes.md')
    await put('.env')
    await put('node_modules/package/index.js', 'installed dependency\n')
    expect(await readWorktreeAtRiskLocalFiles({ worktreePath, mainCheckoutPath })).toMatchObject({
      paths: ['.env', '.memsearch/'],
      complete: true
    })
  })

  it('still allows Runewright build output without a .husky folder', async () => {
    await put('.gitignore', 'node_modules/\ndist/\n')
    await put('node_modules/package/index.js')
    await put('dist/index.js')
    expect(await readWorktreeAtRiskLocalFiles({ worktreePath, mainCheckoutPath })).toMatchObject({
      count: 0,
      complete: true
    })
  })

  it('never treats .husky itself, another _ folder, or nested lookalikes as generated', () => {
    for (const relativePath of [
      '.husky/',
      '_/',
      '_/h',
      'project/.husky/_/',
      'project/.husky/_/h',
      '.husky/_/'
    ]) {
      expect(isRegenerablePath(relativePath)).toBe(false)
    }
    expect(isRegenerableEntry('_', true)).toBe(false)
    expect(isRegenerableEntry('.husky', true)).toBe(false)
  })
})
