import { expect, it } from 'vitest'
import { z } from 'zod'
import { matchedWorkspace } from '../fixtures/matched-run'
import { RECORDED_RUN } from '../fixtures/recorded-spans'
import { MERGE_BASE } from '../fixtures/source-host'
import { lookUp } from '../flow/pinned-index'
import type { DescribedApproval } from '../observation/observation-contract'
import { providePinnedIndex } from '../pinned-index-provider'
import { THIS_HOST } from '../refresh/index-request'
import { comparableRuns } from './comparable-runs'

const readyIndex = z.object({ generationId: z.string() })
const NEVER_INDEXED = 'c'.repeat(40)

async function setup(options: Parameters<typeof matchedWorkspace>[0] = {}) {
  const workspace = await matchedWorkspace(options)
  const { directory, host, open } = workspace
  const { projectKey, workspaceId } = host
  const { store } = await open()
  const at = (generationId: string) => lookUp(store, projectKey, { generationId })!
  let pins = 0
  return {
    ...workspace,
    store,
    at,
    approval: (
      approvedAt: number,
      build: { kind: 'commit' | 'manifest'; digest: string },
      state: DescribedApproval['state'] = 'active'
    ): DescribedApproval => ({
      approvalId: `run-${approvedAt}`,
      state,
      binding: { ...RECORDED_RUN, workspaceId, build, member: null },
      pipelineAttempt: null,
      requestedAt: 0,
      approvedAt,
      expiresAt: 1
    }),
    /** The index of a tree that the host pinned, as a review compares it. */
    async pinned(edit: Record<string, string> = {}) {
      const pin = String((pins += 1)).repeat(64)
      host.state.pins.set(pin, new Map([...host.state.disk, ...Object.entries(edit)]))
      const request = { operationId: `pinned-${pins}`, workspaceId, pin }
      const context = host.context(directory, 'desktop')
      return at(readyIndex.parse(await providePinnedIndex(context, request, open)).generationId)
    },
    about(asked: ReturnType<typeof at>, approvals: DescribedApproval[], before = asked) {
      const { runs, omitted } = comparableRuns(approvals, { asked, before }, store, projectKey)
      return { rows: runs.map(({ approvalId, about }) => [approvalId, about]), runs, omitted }
    }
  }
}

const HEAD = { kind: 'commit', digest: 'a'.repeat(40) } as const

it('compares a run of a commit with a pinned tree of the same files, and with no other', async () => {
  const { approval, about, pinned, index } = await setup()
  const same = await pinned()
  const edited = await pinned({ 'src/added.ts': 'export {}\n' })
  const ofHead = approval(1, HEAD)

  const { rows, runs } = about(same, [ofHead])
  expect(rows).toEqual([['run-1', 'this_index']])
  // The spans are placed in the index of the commit, which is the one that stands for the build.
  expect(runs[0]!.index!.record).toMatchObject({ id: index.generationId, source: { tree: 'head' } })
  expect(about(edited, [ofHead]).rows).toEqual([['run-1', 'another_version']])
  expect(about(edited, [ofHead], same).rows).toEqual([['run-1', 'before']])
})

it('takes equal files for one version only when nothing was left out of either', async () => {
  const { approval, about, host, pinned, refresh } = await setup()
  host.state.disk.set('src/secret.ts', 'export {}\n')
  host.state.omitted.add('src/secret.ts')
  await refresh({ tree: 'head' })
  const tree = await pinned()
  const { rows, runs } = about(tree, [approval(1, HEAD)])
  expect(runs[0]!.index!.record.source.manifestDigest).toBe(tree.record.source.manifestDigest)
  expect(rows).toEqual([['run-1', 'another_version']])
})

it('takes the runs of the asked index first, then those before it, then the latest', async () => {
  const { approval, about, at, index, refresh } = await setup({
    base: { 'src/old.ts': 'export {}\n' }
  })
  const base = at(await refresh({ tree: 'base', base: MERGE_BASE }))
  const approvals = [
    ...Array.from({ length: 9 }, (_, count) =>
      approval(10 + count, { kind: 'commit', digest: NEVER_INDEXED })
    ),
    approval(2, { kind: 'commit', digest: MERGE_BASE }),
    approval(1, HEAD, 'stopped'),
    approval(30, HEAD, 'erased'),
    approval(31, HEAD, 'requested')
  ]
  const { rows, omitted } = about(at(index.generationId), approvals, base)
  expect(rows).toEqual([
    ['run-1', 'this_index'],
    ['run-2', 'before'],
    // Nobody can say which version these are of.
    ...[18, 17, 16, 15, 14, 13].map((at) => [`run-${at}`, null])
  ])
  expect(omitted).toBe(3)
})

it('finds no index for a part of a tree, saved files or another workspace', async () => {
  const { approval, about, at, refresh, store, host } = await setup()
  const saved = at(await refresh())
  const manifest = approval(1, {
    kind: 'manifest',
    digest: saved.record.source.manifestDigest
  })
  expect(about(saved, [manifest]).rows).toEqual([['run-1', 'this_index']])

  host.state.headCommit = 'b'.repeat(40)
  const next = approval(2, { kind: 'commit', digest: 'b'.repeat(40) })
  const part = at(await refresh({ tree: 'head', within: 'src/main' }))
  expect(store.generationsOf(THIS_HOST, host.projectKey)).toContainEqual(part.record)
  expect(about(at(await refresh()), [next]).rows).toEqual([['run-2', null]])
  await refresh({ tree: 'head' })
  expect(about(saved, [next]).rows).toEqual([['run-2', 'this_index']])

  const { binding } = next
  const elsewhere = { ...next, binding: { ...binding!, workspaceId: 'worktree:w2' } }
  expect(about(saved, [elsewhere]).rows).toEqual([])
})

it('compares the run of a folder by the manifest of its files', async () => {
  const { approval, about, at, index, host, refresh } = await setup({ kind: 'folder' })
  const folder = at(index.generationId)
  const run = approval(1, { kind: 'manifest', digest: folder.record.source.manifestDigest })
  expect(about(folder, [run]).rows).toEqual([['run-1', 'this_index']])
  host.state.disk.set('src/added.ts', 'export {}\n')
  expect(about(at(await refresh()), [run]).rows).toEqual([['run-1', null]])
})
