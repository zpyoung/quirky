import { expect, it, vi } from 'vitest'
import {
  GitReviewBehaviorParams,
  type GitReviewBehaviorResult,
  type GitReviewSourceParams,
  type ReviewedVersions
} from '../../shared/rpc-contract/review-behavior-params'
import { PinnedSourceTrees } from '../plugins/pinned-source-trees'
import type { ProviderReader } from '../plugins/plugin-provider-read'
import type { AnalyzerPluginHost } from './analyzed-workspace'
import { analyzerStandIn } from './analyzer-stand-in.test-fixture'
import { BEHAVIOR_ANALYZER, BehaviorReviews } from './behavior-reviews'
import { ComparedTreesReader } from './compared-trees'
import { readReviewBehavior, readReviewSource } from './review-behavior'
import { reviewRepository } from './review-repository.test-fixture'

const DESKTOP: ProviderReader = { kind: 'desktop', subject: 'desktop' }
const PHONE: ProviderReader = { kind: 'paired-device', subject: 'phone' }
const TOPIC = { workspaceId: 'worktree:topic' }
const REPO = { repoId: 'repo' }

/** One project of two repositories, a branch in the first, and a base that went on without it. */
function harness(answers?: Parameters<typeof analyzerStandIn>[0]) {
  const repository = reviewRepository()
  const other = reviewRepository()
  const { root, git, commit } = repository
  const left = commit({ 'src/client.ts': 'one', 'src/id_rsa': 'private' })
  git('switch', '--quiet', '--create', 'topic')
  const head = commit({ 'src/client.ts': 'two' })
  git('switch', '--quiet', 'main')
  const base = commit({ 'src/other.ts': 'main went on' })
  const elsewhere = other.commit({ 'src/client.ts': 'of the other repository' })

  const analyzer = analyzerStandIn(answers)
  const pins = new PinnedSourceTrees()
  const workspaces: Record<string, { kind: 'git' | 'folder'; path: string; remote: boolean }> = {
    'worktree:topic': { kind: 'git', path: root, remote: false },
    'worktree:other': { kind: 'git', path: other.root, remote: false },
    'folder:notes': { kind: 'folder', path: root, remote: false }
  }
  const scopes = ['project:app', 'folder:notes']
  const state = { scopes, stored: scopes, workspaces }
  const plugins: AnalyzerPluginHost = {
    ...analyzer.port,
    findValidPlugin: () => ({ pluginKey: BEHAVIOR_ANALYZER, projectScopes: state.scopes }),
    options: {
      projectGrants: () => ({ [BEHAVIOR_ANALYZER]: state.stored }),
      projectCatalog: async () => ({
        projects: [{ id: 'app', displayName: 'App', sourceRepoIds: ['repo', 'other'] }],
        folders: [{ id: 'notes', name: 'Notes', projectGroupId: null }],
        repos: [
          { id: 'repo', projectGroupId: null },
          { id: 'other', projectGroupId: null }
        ],
        worktrees: [
          { id: 'topic', repoId: 'repo', projectId: 'app' },
          { id: 'other', repoId: 'other', projectId: 'app' }
        ],
        groups: []
      }),
      sourceSnapshots: {
        resolveWorkspace: async (id) => state.workspaces[id] ?? null,
        pinnedTrees: pins
      }
    }
  }
  const host = {
    plugins,
    reviews: new BehaviorReviews(() => plugins),
    trees: new ComparedTreesReader(),
    signal: new AbortController().signal
  }
  const versions: ReviewedVersions = {
    member: TOPIC,
    provider: 'git',
    comparison: { mode: 'merge-base', base, head }
  }
  const read = (
    over: Partial<GitReviewBehaviorParams> = {},
    reader: ProviderReader | null = DESKTOP
  ) => readReviewBehavior({ ...versions, start: true, retry: false, ...over }, { ...host, reader })
  const settled = (over?: Partial<GitReviewBehaviorParams>): Promise<GitReviewBehaviorResult> =>
    vi.waitFor(
      async () => {
        const answer = await read(over)
        expect(answer.behavior.state).not.toBe('building')
        return answer
      },
      { timeout: 10_000 }
    )
  const source = (
    over: Partial<GitReviewSourceParams> = {},
    reader: ProviderReader | null = DESKTOP
  ) =>
    readReviewSource(
      { ...versions, side: 'after', path: 'src/client.ts', line: 1, endLine: 1, ...over },
      { ...host, reader }
    )
  return { analyzer, repository, state, read, settled, source, left, base, head, elsewhere }
}

function reasonOf({ behavior, pinned }: GitReviewBehaviorResult) {
  return [behavior.state === 'unavailable' ? behavior.reason : behavior.state, pinned === null]
}

it('gives a branch, a pull request and a merge request of the same code one comparison', async () => {
  const { analyzer, settled, left, base, head } = harness()
  const branch = await settled({ refs: { base: 'main', head: 'topic' } })
  // GitHub names the tip of the base, GitLab the commit where the branch left it.
  const pull = await settled({ member: REPO, provider: 'github' })
  const merge = await settled({
    member: REPO,
    provider: 'gitlab',
    comparison: { mode: 'merge-base', base: left, head }
  })
  expect(branch.pinned).toMatchObject({
    provider: 'git',
    repoId: 'repo',
    base: { commit: left },
    head: { commit: head }
  })
  expect(left).not.toBe(base)
  expect(pull).toEqual({ ...branch, pinned: { ...branch.pinned, provider: 'github' } })
  expect(merge).toEqual({ ...branch, pinned: { ...branch.pinned, provider: 'gitlab' } })
  expect(branch.behavior).toMatchObject({ state: 'ready', review: { changes: [{ id: 'c1' }] } })
  expect(analyzer.asked.filter(({ name }) => name === 'compare_behavior')).toHaveLength(1)
})

it('says what is approved in a workspace only beside a review of that workspace', async () => {
  const { analyzer, read, settled } = harness({
    find_verification_gaps: () => ({ status: 'refused', reason: 'objective_needed' })
  })
  for (const provider of ['github', 'gitlab'] as const) {
    const { behavior } = await settled({ member: REPO, provider })
    expect(behavior).toMatchObject({ state: 'ready' })
    expect(behavior).not.toHaveProperty('requirements')
  }
  expect(analyzer.asked.filter(({ name }) => name === 'find_verification_gaps')).toEqual([])
  await vi.waitFor(async () =>
    expect((await read()).behavior).toMatchObject({ requirements: { state: 'objective_needed' } })
  )
  expect((await read({ member: REPO })).behavior).not.toHaveProperty('requirements')
})

it('keeps a run that ends after a force push away from the new head', async () => {
  let finish = (): void => {}
  const held = new Promise<void>((resolve) => {
    finish = resolve
  })
  const { repository, read, settled, base, head } = harness({
    index_pinned_tree: async ({ pin }) => {
      await held
      return { status: 'ready', generationId: String(pin), complete: true, publishedAt: 1 }
    }
  })
  const refs = { base: 'main', head: 'topic' }
  await expect(read({ refs })).resolves.toMatchObject({
    moved: false,
    behavior: { state: 'building' }
  })
  repository.git('switch', '--quiet', 'topic')
  const pushed = repository.commit({ 'src/client.ts': 'three' }, '--amend')
  await expect(read({ refs })).resolves.toMatchObject({ moved: true })
  const latest = {
    comparison: { mode: 'merge-base', base, head: pushed },
    refs,
    start: false
  } as const
  finish()

  const old = await settled({ refs })
  expect(old).toMatchObject({ moved: true, pinned: { head: { commit: head } } })
  expect(old.behavior.state).toBe('ready')
  await expect(read(latest)).resolves.toMatchObject({
    moved: false,
    pinned: { head: { commit: pushed } },
    behavior: { state: 'idle' }
  })
})

it('looks a commit up in the named repository only', async () => {
  const { analyzer, read, settled, elsewhere } = harness()
  const comparison = { mode: 'direct', base: null, head: elsewhere } as const
  expect(reasonOf(await read({ member: REPO, comparison }))).toEqual(['not-fetched', true])
  expect(analyzer.asked).toEqual([])
  await expect(settled({ member: { repoId: 'other' }, comparison })).resolves.toMatchObject({
    pinned: { repoId: 'other', workspaceId: 'worktree:other' },
    behavior: { state: 'ready' }
  })
  expect(reasonOf(await read({ member: { repoId: 'unknown' } }))).toEqual(['not-granted', true])
})

it('ends a comparison with the grant, and tells a phone only that there is none', async () => {
  const { analyzer, state, settled, read, source } = harness()
  expect((await settled()).behavior.state).toBe('ready')
  analyzer.check.mockRejectedValueOnce(new Error('scope_denied'))
  expect(reasonOf(await read({}, PHONE))).toEqual(['not-enabled', true])

  const missing = {
    comparison: { mode: 'direct', base: null, head: 'd'.repeat(40) }
  } as const
  expect(reasonOf(await read(missing, PHONE))).toEqual(['not-fetched', true])
  state.stored = []
  expect(reasonOf(await read())).toEqual(['not-granted', true])
  await expect(source()).resolves.toEqual({ ok: false })
  state.stored = state.scopes = ['project:elsewhere']
  expect(reasonOf(await read())).toEqual(['not-granted', true])
  expect(reasonOf(await read({}, PHONE))).toEqual(['not-enabled', true])
  expect(reasonOf(await read(missing, PHONE))).toEqual(['not-enabled', true])
  expect(reasonOf(await read({}, null))).toEqual(['not-enabled', true])
  await expect(source()).resolves.toEqual({ ok: false })
})

it('explains a folder without versions and a workspace on another computer', async () => {
  const { state, read } = harness()
  const folder = { member: { workspaceId: 'folder:notes' } }
  expect(reasonOf(await read(folder))).toEqual(['no-versions', true])
  const comparison = { mode: 'unpinned' } as const
  expect(reasonOf(await read({ ...folder, comparison }))).toEqual(['no-versions', true])
  expect(reasonOf(await read({ comparison }))).toEqual(['not-pinned', true])
  state.workspaces['worktree:topic'] = { kind: 'git', path: '/remote', remote: true }
  expect(reasonOf(await read())).toEqual(['remote', true])
  expect(reasonOf(await read({ member: REPO }))).toEqual(['remote', true])
  expect(reasonOf(await read({}, PHONE))).toEqual(['not-enabled', true])
})

it('reads a cited line from the pinned version, and never a secret', async () => {
  const { source } = harness()
  await expect(source()).resolves.toEqual({ ok: true, firstLine: 1, lines: ['two'] })
  await expect(source({ side: 'before' })).resolves.toEqual({
    ok: true,
    firstLine: 1,
    lines: ['one']
  })
  await expect(source({ path: 'src/id_rsa' })).resolves.toEqual({ ok: false })
  await expect(source({}, null)).resolves.toEqual({ ok: false })
})

it('withholds lines from a device whose grant ended while they were read', async () => {
  const { analyzer, source } = harness()
  analyzer.check
    .mockResolvedValueOnce({ available: true, revision: 'one' })
    .mockRejectedValueOnce(new Error('scope_denied'))
  await expect(source({}, PHONE)).resolves.toEqual({ ok: false })
  await expect(source({}, PHONE)).resolves.toMatchObject({ ok: true, lines: ['two'] })
})

it('takes no option, second line or search for a ref', () => {
  const versions = {
    member: TOPIC,
    provider: 'git',
    comparison: { mode: 'direct', base: null, head: 'a'.repeat(40) }
  }
  for (const head of ['--all', 'topic\nmain', '', ':/fix', 'HEAD^{/fix}']) {
    const refs = { base: 'origin/main', head }
    expect(GitReviewBehaviorParams.safeParse({ ...versions, refs }).success).toBe(false)
  }
  const refs = { base: 'origin/main', head: 'HEAD' }
  expect(GitReviewBehaviorParams.safeParse({ ...versions, refs }).success).toBe(true)
})
