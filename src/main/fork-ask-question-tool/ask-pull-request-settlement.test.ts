import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AskDb } from './ask-db'
import { AskRegistry } from './ask-registry'
import {
  settleAsksOfEndedPullRequest,
  worktreesAwaitingPullRequests
} from './ask-pull-request-settlement'
import {
  validateAskSpec,
  type AskRegistryEvent,
  type AskSpec
} from '../../shared/fork-ask-question-tool/ask-question-schema'
import type { PRInfo } from '../../shared/github/pull-request-types'
import type { GitHubPRRefreshCandidate } from '../../shared/github/pull-request-refresh-types'
import { PullRequestSource, type PullRequestCache } from '../needs-you/sources/pull-request'
import { sourceTestLedger } from '../needs-you/sources/source-test-ledger.test-fixture'

const SHOPSCOUT = { id: 'repo-shopscout', path: '/work/shopscout', displayName: 'ShopScout' }
const OTHER_REPO = { id: 'repo-runewright', path: '/work/runewright', displayName: 'Runewright' }
const SHOPPING_WORKTREE = {
  id: 'repo-shopscout::/work/feat-shopping-mode',
  repoId: SHOPSCOUT.id,
  branch: 'refs/heads/feat/shopping-mode',
  linkedPR: null
}
const SIBLING_WORKTREE = {
  id: 'repo-shopscout::/work/main',
  repoId: SHOPSCOUT.id,
  branch: 'refs/heads/main',
  linkedPR: null
}
const OTHER_WORKTREE = {
  id: 'repo-runewright::/work/rune',
  repoId: OTHER_REPO.id,
  branch: 'refs/heads/feat/rune',
  linkedPR: null
}

// the person's Needs you row, word for word
function mergeQuestion(about: unknown): AskSpec {
  const validation = validateAskSpec({
    ...(about === undefined ? {} : { about }),
    questions: [
      {
        id: 'next',
        type: 'select',
        question:
          'PR #15 (Shopping mode, first slice) is open and not merged. What should happen next?',
        options: [
          { value: 'try', label: 'Try it with live data before merging' },
          { value: 'merge', label: "Good as is, I'll merge it" }
        ]
      }
    ]
  })
  if (!validation.ok) {
    throw new Error(JSON.stringify(validation.errors))
  }
  return validation.spec
}

function shoppingPR(state: PRInfo['state']): PRInfo {
  return {
    number: 15,
    title: 'Shopping mode, first slice',
    state,
    url: 'https://github.com/owner/shopscout/pull/15',
    // pending checks keep an open PR out of Needs you, so only the waiting question can watch it
    checksStatus: state === 'open' ? 'pending' : 'success',
    updatedAt: '2026-12-23T02:57:00Z',
    mergeable: state === 'open' ? 'MERGEABLE' : 'UNKNOWN',
    headSha: 'sha-15'
  }
}

function cacheOf(pr: PRInfo, fetchedAt: number): PullRequestCache {
  return { 'repo-shopscout::feat/shopping-mode': { data: pr, fetchedAt } }
}

describe('settling questions about a pull request that merged', () => {
  let db: AskDb
  let disposeLedger: () => void = () => {}

  beforeEach(() => {
    db = new AskDb(':memory:')
  })

  afterEach(() => {
    disposeLedger()
    db.close()
  })

  function host(registry: AskRegistry) {
    const { ledger, dispose } = sourceTestLedger(() => 9_000)
    disposeLedger = dispose
    // wired as startNeedsYouSources wires the host's own source
    return new PullRequestSource({
      ledger: () => ledger,
      listWorktrees: async () => [SHOPPING_WORKTREE, SIBLING_WORKTREE, OTHER_WORKTREE],
      readRepos: () => [SHOPSCOUT, OTHER_REPO],
      now: () => 9_000,
      watchedWorktreeIds: () => worktreesAwaitingPullRequests(registry),
      onPullRequestEnded: (ended) => {
        settleAsksOfEndedPullRequest(registry, ended)
      }
    })
  }

  async function ask(registry: AskRegistry, worktreeId: string, about: unknown, requestId: string) {
    const { askId } = await registry.register(
      mergeQuestion(about),
      { paneKey: `pane:${requestId}`, worktreeId },
      { requestId }
    )
    return askId
  }

  it("ends the asker's wait once the PR it asked about is merged on its page", async () => {
    const registry = new AskRegistry(db)
    const events: AskRegistryEvent[] = []
    registry.onAskChanged((event) => events.push(event))
    const source = host(registry)
    const about = { pullRequest: 15, decision: 'merge' }
    const asked = await ask(registry, SHOPPING_WORKTREE.id, about, 'shopscout-15')
    const fromSibling = await ask(registry, SIBLING_WORKTREE.id, about, 'shopscout-15-main')
    const untagged = await ask(registry, SHOPPING_WORKTREE.id, undefined, 'untagged')
    const otherRepo = await ask(registry, OTHER_WORKTREE.id, about, 'runewright-15')
    const waiting = registry.waitChunk(asked, 60_000, new AbortController().signal)

    await source.observe(cacheOf(shoppingPR('open'), 1))
    expect(registry.listOpen()).toHaveLength(4)

    await source.observe(cacheOf(shoppingPR('merged'), 2))

    await expect(waiting).resolves.toMatchObject({
      status: 'unavailable',
      askId: asked,
      reason: 'overtaken: pull request #15 was merged, so this question no longer needs an answer'
    })
    expect(
      events.filter((event) => event.status === 'unavailable').map((event) => event.askId)
    ).toEqual(expect.arrayContaining([asked, fromSibling]))
    expect(
      registry
        .listOpen()
        .map((open) => open.askId)
        .toSorted()
    ).toEqual([untagged, otherRepo].toSorted())
  })

  it('settles a question that waited through a restart when the merge is first seen after it', async () => {
    const before = new AskRegistry(db)
    const asked = await ask(
      before,
      SHOPPING_WORKTREE.id,
      { pullRequest: 15, decision: 'merge' },
      'restart'
    )

    const registry = new AskRegistry(db)
    await host(registry).observe(cacheOf(shoppingPR('merged'), 2))

    expect(db.getAsk(asked)).toMatchObject({ status: 'unavailable' })
    expect(registry.listOpen()).toEqual([])
  })

  it('settles the question when the PR is closed instead of merged', async () => {
    const registry = new AskRegistry(db)
    const asked = await ask(
      registry,
      SHOPPING_WORKTREE.id,
      { pullRequest: 15, decision: 'merge' },
      'closed'
    )

    await host(registry).observe(cacheOf(shoppingPR('closed'), 2))

    await expect(registry.waitChunk(asked, 1, new AbortController().signal)).resolves.toMatchObject(
      {
        status: 'unavailable',
        reason: 'overtaken: pull request #15 was closed, so this question no longer needs an answer'
      }
    )
  })

  it('keeps rechecking the PR while a question waits on it, with no window open', async () => {
    const registry = new AskRegistry(db)
    const source = host(registry)
    await source.observe(cacheOf(shoppingPR('open'), 1))
    const queued: GitHubPRRefreshCandidate[] = []
    source.refresh((candidate) => queued.push(candidate))
    expect(queued).toEqual([])

    await ask(registry, SHOPPING_WORKTREE.id, { pullRequest: 15, decision: 'merge' }, 'watch')
    source.refresh((candidate) => queued.push(candidate))

    expect(queued).toEqual([
      expect.objectContaining({ worktreeId: SHOPPING_WORKTREE.id, linkedPRNumber: 15 })
    ])
  })
})
