import { execFileSync } from 'node:child_process'
import { expect, it } from 'vitest'
import type { ReviewComparison } from '../../shared/rpc-contract/review-behavior-params'
import { ComparedTreesReader, type ComparedTrees } from './compared-trees'
import { reviewRepository } from './review-repository.test-fixture'

const { signal } = new AbortController()

async function read(
  cwd: string,
  comparison: ReviewComparison,
  reader = new ComparedTreesReader()
): Promise<ComparedTrees> {
  const found = await reader.read(cwd, comparison, signal)
  if (typeof found === 'string') {
    throw new Error(found)
  }
  return found
}

it('compares from where the head left its base, however far the base went on', async () => {
  const { root, git, commit, tree } = reviewRepository()
  const left = commit({ 'src/a.ts': 'one' })
  git('switch', '--quiet', '--create', 'topic')
  const head = commit({ 'src/a.ts': 'two' })
  git('switch', '--quiet', 'main')
  const tip = commit({ 'src/other.ts': 'main went on' })

  const fromTip = await read(root, { mode: 'merge-base', base: tip, head })
  expect(fromTip).toEqual({
    base: { commit: left, tree: tree(left) },
    head: { commit: head, tree: tree(head) },
    paths: ['src/a.ts']
  })
  await expect(read(root, { mode: 'merge-base', base: left, head })).resolves.toEqual(fromTip)
  await expect(read(root, { mode: 'direct', base: tip, head })).resolves.toMatchObject({
    base: { commit: tip },
    paths: ['src/a.ts', 'src/other.ts']
  })
})

it('names a removed file, both names of a renamed one and a binary one', async () => {
  const { root, git, commit } = reviewRepository()
  const base = commit({
    'web/old.ts': 'export const kept = 1\n'.repeat(20),
    'web/gone.ts': 'gone',
    'logo.png': Buffer.from([0, 1, 2])
  })
  git('mv', 'web/old.ts', 'web/new.ts')
  const head = commit({ 'web/gone.ts': null, 'logo.png': Buffer.from([0, 3]) })
  const { paths } = await read(root, { mode: 'direct', base, head })
  expect(paths.toSorted()).toEqual(['logo.png', 'web/gone.ts', 'web/new.ts', 'web/old.ts'])
})

it('compares a first commit with nothing, and two captured trees with each other', async () => {
  const { root, commit, tree } = reviewRepository()
  const head = commit({ 'src/a.ts': 'one' })
  const next = commit({ 'src/a.ts': 'two' })
  await expect(read(root, { mode: 'direct', base: null, head })).resolves.toMatchObject({
    base: { commit: null },
    paths: ['src/a.ts']
  })
  const [before, after] = [tree(head), tree(next)]
  await expect(read(root, { mode: 'snapshots', before, after })).resolves.toEqual({
    base: { commit: null, tree: before },
    head: { commit: null, tree: after },
    paths: ['src/a.ts']
  })
  const asCommit = { mode: 'snapshots', before, after: next } as const
  await expect(new ComparedTreesReader().read(root, asCommit, signal)).resolves.toBe(
    'versions-gone'
  )
})

it('says that commits share nothing', async () => {
  const { root, git, commit } = reviewRepository()
  const base = commit({ 'a.ts': 'one' })
  git('switch', '--quiet', '--orphan', 'apart')
  const head = commit({ 'b.ts': 'two' })
  const comparison = { mode: 'merge-base', base, head } as const
  await expect(new ComparedTreesReader().read(root, comparison, signal)).resolves.toBe(
    'no-common-base'
  )
})

it('never fetches a commit, even where Git would do so by itself', async () => {
  const origin = reviewRepository()
  origin.git('config', 'uploadpack.allowFilter', 'true')
  origin.git('config', 'uploadpack.allowAnySHA1InWant', 'true')
  const base = origin.commit({ 'a.ts': 'one' })
  const { root, git } = reviewRepository()
  git('clone', '--quiet', '--filter=blob:none', `file://${origin.root}`, 'clone')
  const clone = `${root}/clone`
  const head = origin.commit({ 'a.ts': 'two' })

  const reader = new ComparedTreesReader()
  const comparison = { mode: 'merge-base', base, head } as const
  await expect(reader.read(clone, comparison, signal)).resolves.toBe('not-fetched')
  // This one lists what is there, so it can't fetch the commit it looks for.
  const held = execFileSync('git', ['cat-file', '--batch-all-objects', '--batch-check'], {
    cwd: clone,
    encoding: 'utf8'
  })
  expect(held).toContain(base)
  expect(held).not.toContain(head)

  // Once the reader fetched it, the same question has an answer.
  execFileSync('git', ['fetch', '--quiet'], { cwd: clone })
  await expect(read(clone, comparison, reader)).resolves.toMatchObject({ head: { commit: head } })
})

it('says when a ref stands for other code, and not when only its base went on', async () => {
  const { root, git, commit } = reviewRepository()
  const base = commit({ 'src/a.ts': 'one' })
  git('switch', '--quiet', '--create', 'topic')
  const head = commit({ 'src/a.ts': 'two' })
  const reader = new ComparedTreesReader()
  const comparison = { mode: 'merge-base', base, head } as const
  const pinned = await read(root, comparison, reader)
  const moved = (refs?: { base: string; head: string }) =>
    reader.moved(root, comparison, refs, pinned, signal)
  const refs = { base: 'main', head: 'topic' }

  await expect(moved(refs)).resolves.toBe(false)
  git('switch', '--quiet', 'main')
  commit({ 'src/other.ts': 'main went on' })
  await expect(moved(refs)).resolves.toBe(false)
  git('switch', '--quiet', 'topic')
  git('commit', '--quiet', '--amend', '--message=same code')
  git('tag', 'topic', base)
  await expect(moved(refs)).resolves.toBe(false)
  commit({ 'src/a.ts': 'three' }, '--amend')
  await expect(moved(refs)).resolves.toBe(true)
  await expect(moved({ base: 'main', head: 'deleted' })).resolves.toBe(true)
  await expect(moved()).resolves.toBe(false)
})
