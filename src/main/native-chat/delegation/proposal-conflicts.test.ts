import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { copyTree, removeLeftoverCopies, takeProposal, workspaceTree } from './delegated-copies'
import { proposalConflicts } from './proposal-conflicts'

const LINES = Array.from({ length: 12 }, (_, index) => `line ${index + 1}`)

let base: string
let workspace: string

const git = (...args: string[]): string =>
  execFileSync('git', args, { cwd: workspace, encoding: 'utf8' })

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'quirky-proposals-'))
  workspace = join(base, 'workspace')
  mkdirSync(workspace)
  writeFileSync(join(workspace, 'a.txt'), `${LINES.join('\n')}\n`)
  writeFileSync(join(workspace, '.gitignore'), 'ignored\n')
  git('init', '--quiet')
  git('config', 'user.name', 'Quirky Test')
  git('config', 'user.email', 'quirky@example.test')
  git('config', 'commit.gpgSign', 'false')
  git('add', '--all')
  git('commit', '--quiet', '-m', 'start')
})

afterEach(() => rmSync(base, { recursive: true, force: true }))

/** What a specialist leaves that changed one line, and perhaps wrote other files. */
async function propose(title: string, line: number | null, others: Record<string, string> = {}) {
  const { tree } = await workspaceTree(workspace)
  const folder = join(base, title)
  const copy = await copyTree(workspace, tree, folder)
  if (line !== null) {
    const lines = readFileSync(join(copy, 'a.txt'), 'utf8').split('\n')
    lines[line - 1] = `${title} was here`
    writeFileSync(join(copy, 'a.txt'), lines.join('\n'))
  }
  for (const [name, text] of Object.entries(others)) {
    writeFileSync(join(copy, name), text)
  }
  const patchFile = join(folder, 'changes.patch')
  return { title, proposal: await takeProposal(workspace, { base: tree, copy, patchFile }) }
}

const conflicts = async (...proposals: Awaited<ReturnType<typeof propose>>[]) =>
  proposalConflicts(workspace, proposals, (await workspaceTree(workspace)).tree)

describe('proposals of edit tasks', () => {
  it('starts from uncommitted work and touches neither the workspace nor its index', async () => {
    writeFileSync(join(workspace, 'a.txt'), 'uncommitted\n')
    writeFileSync(join(workspace, 'new.txt'), 'untracked\n')
    const before = git('status', '--porcelain')

    const { proposal } = await propose('one', null, { 'b.txt': 'b\n', ignored: 'build output' })

    expect(proposal.files).toEqual(['b.txt'])
    expect(git('status', '--porcelain')).toBe(before)
    expect(existsSync(join(workspace, 'b.txt'))).toBe(false)
    git('apply', proposal.patch ?? 'no patch')
    expect(readFileSync(join(workspace, 'b.txt'), 'utf8')).toBe('b\n')
    expect(readFileSync(join(workspace, 'a.txt'), 'utf8')).toBe('uncommitted\n')
  })

  it('names the file two proposals change in ways that don’t fit', async () => {
    const found = await conflicts(await propose('one', 3), await propose('two', 3))
    expect(found).toEqual([expect.stringContaining('“one” and “two” change a.txt in ways that')])
  })

  it('says that two changes far apart in one file can be merged', async () => {
    const found = await conflicts(await propose('one', 1), await propose('two', 12))
    expect(found).toEqual([expect.stringContaining('Git can merge them')])
  })

  it('has nothing to say about different files or a proposal without changes', async () => {
    const found = await conflicts(
      await propose('one', 1),
      await propose('two', null, { 'b.txt': 'b\n' }),
      await propose('three', null)
    )
    expect(found).toEqual([])
  })

  it('says when the workspace moved on under a proposal', async () => {
    const one = await propose('one', 3)
    writeFileSync(join(workspace, 'a.txt'), 'the lead changed it\n')
    expect(await conflicts(one)).toEqual([
      expect.stringContaining('The workspace changed a.txt after “one” took its copy')
    ])
  })
})

it('removes the files of a delegation nobody runs, and its patches once they are old', async () => {
  await propose('left', 1)
  await propose('running', 1)
  const patch = join(base, 'left', 'changes.patch')
  const clean = (now: number) =>
    removeLeftoverCopies(base, {
      kept: new Set(['workspace']),
      running: new Set(['running', 'workspace']),
      now
    })

  await clean(Date.now())
  expect(existsSync(join(base, 'left', 'files'))).toBe(false)
  expect(existsSync(join(base, 'running', 'files'))).toBe(true)
  expect(existsSync(patch)).toBe(true)

  await clean(Date.now() + 15 * 86_400_000)
  expect(existsSync(patch)).toBe(false)
  expect(existsSync(join(base, 'running', 'files'))).toBe(true)
})
