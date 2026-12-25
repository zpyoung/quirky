import { expect, it, vi } from 'vitest'
import { z } from 'zod'
import { provideBehavior } from '../../../plugins/code-intelligence/src/behavior-provider'
import { pluginPanels } from '../../../plugins/code-intelligence/src/fixtures/golden-edits'
import { indexedWorkspace } from '../../../plugins/code-intelligence/src/fixtures/indexed-workspace'
import { providePinnedIndex } from '../../../plugins/code-intelligence/src/pinned-index-provider'
import type {
  GitReviewBehaviorResult,
  ReviewedVersions
} from '../../shared/rpc-contract/review-behavior-params'
import { PinnedSourceTrees } from '../plugins/pinned-source-trees'
import type { AnalyzerPluginHost } from './analyzed-workspace'
import { BEHAVIOR_ANALYZER, BehaviorReviews } from './behavior-reviews'
import { ComparedTreesReader } from './compared-trees'
import { readReviewBehavior } from './review-behavior'
import { reviewRepository, type ReviewRepository } from './review-repository.test-fixture'

const jsonObject = z.record(z.string(), z.json())
const question = z.object({ name: z.string(), input: z.record(z.string(), z.unknown()) })
const PANELS = 'src/renderer/src/store/plugin-panels.ts'

/** The real analyzer over the trees that the host pinned in one checkout. */
function analyzedCheckout({ root, git }: ReviewRepository, id: string, repoId: string) {
  const owner = { projectKey: 'project:app', workspaceId: `worktree:${id}` }
  const pins = new PinnedSourceTrees()
  const { directory, host, open } = indexedWorkspace({}, undefined, owner)
  const context = host.context(directory, 'desktop')
  const provide = async (name: string, input: Record<string, unknown>): Promise<unknown> => {
    if (name === 'compare_behavior') {
      return provideBehavior(context, input, open)
    }
    const pin = String(input.pin)
    const tree = pins.treeFor(pin, owner)?.tree ?? ''
    const paths = git('ls-tree', '-r', '--name-only', tree).split('\n')
    host.state.pins.set(
      pin,
      new Map(paths.map((path) => [path, git('cat-file', 'blob', `${tree}:${path}`)]))
    )
    return providePinnedIndex(context, input, open)
  }
  const plugins: AnalyzerPluginHost = {
    providers: {
      check: async () => ({ available: true, revision: 'one' }),
      read: async (request) => {
        const { name, input } = question.parse(request)
        return { available: true, result: jsonObject.parse(await provide(name, input)) }
      }
    },
    findValidPlugin: () => ({ pluginKey: BEHAVIOR_ANALYZER, projectScopes: [owner.projectKey] }),
    options: {
      projectCatalog: async () => ({
        projects: [{ id: 'app', displayName: 'App', sourceRepoIds: [repoId] }],
        folders: [],
        repos: [{ id: repoId, projectGroupId: null }],
        worktrees: [{ id, repoId, projectId: 'app' }],
        groups: []
      }),
      sourceSnapshots: {
        resolveWorkspace: async () => ({ kind: 'git', path: root, remote: false }),
        pinnedTrees: pins
      }
    }
  }
  const reviews = new BehaviorReviews(() => plugins)
  const trees = new ComparedTreesReader()
  return (versions: ReviewedVersions): Promise<GitReviewBehaviorResult> =>
    vi.waitFor(
      async () => {
        const answer = await readReviewBehavior(
          { ...versions, start: true, retry: false },
          {
            plugins,
            reviews,
            trees,
            reader: { kind: 'desktop', subject: 'desktop' },
            signal: new AbortController().signal
          }
        )
        expect(answer.behavior.state).toBe('ready')
        return answer
      },
      { timeout: 20_000 }
    )
}

function changeIds({ behavior }: GitReviewBehaviorResult): string[] {
  return behavior.state === 'ready' ? behavior.review.changes.map(({ id }) => id) : []
}

it('finds the retry policy of quirky#1319 under the same IDs by Git, GitHub and GitLab', async () => {
  const repository = reviewRepository()
  const { git, commit } = repository
  const left = commit(pluginPanels('before'))
  git('switch', '--quiet', '--create', 'topic')
  const head = commit(pluginPanels('after'))
  git('switch', '--quiet', 'main')
  const tip = commit({ 'docs/later.md': 'main went on' })

  // The branch in one checkout, the hosted reviews in another one of the same repository.
  const branch = await analyzedCheckout(
    repository,
    'branch',
    'repo'
  )({
    member: { workspaceId: 'worktree:branch' },
    provider: 'git',
    comparison: { mode: 'merge-base', base: tip, head }
  })
  const hosted = analyzedCheckout(repository, 'main', 'repo')
  const pull = await hosted({
    member: { repoId: 'repo' },
    provider: 'github',
    comparison: { mode: 'merge-base', base: tip, head }
  })
  const merge = await hosted({
    member: { repoId: 'repo' },
    provider: 'gitlab',
    comparison: { mode: 'merge-base', base: left, head }
  })

  const { behavior } = branch
  const [first] = behavior.state === 'ready' ? behavior.review.changes : []
  expect(first).toMatchObject({
    kind: 'retry_limit_changed',
    capability: { path: PANELS },
    before: { limit: { value: 2 } },
    after: { limit: null }
  })
  expect(changeIds(branch).length).toBeGreaterThan(0)
  expect(changeIds(pull)).toEqual(changeIds(branch))
  expect(changeIds(merge)).toEqual(changeIds(branch))
}, 60_000)
