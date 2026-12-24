import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AskDb } from './ask-db'
import { AskRegistry } from './ask-registry'
import {
  AskedPullRequestRecheck,
  settleAsksOfEndedPullRequest,
  type AskedPullRequest
} from './ask-pull-request-settlement'
import {
  validateAskSpec,
  type AskQuestion,
  type AskRegistryEvent,
  type AskSpec
} from '../../shared/fork-ask-question-tool/ask-question-schema'
import type { PRInfo } from '../../shared/github/pull-request-types'
import { PullRequestSource, type PullRequestCache } from '../needs-you/sources/pull-request'
import { sourceTestLedger } from '../needs-you/sources/source-test-ledger.test-fixture'

const SHOPSCOUT = { id: 'repo-shopscout', path: '/work/shopscout', displayName: 'ShopScout' }
const RUNEWRIGHT = { id: 'repo-runewright', path: '/work/runewright', displayName: 'Runewright' }
// the branch the merged PR page showed (rounds/3/screen/0230.yml)
const SHOPPING_WORKTREE = {
  id: 'repo-shopscout::/work/feat-shopping-mode-first-slice',
  repoId: SHOPSCOUT.id,
  branch: 'refs/heads/zpyoung/feat-shopping-mode-first-slice',
  linkedPR: null
}
const SIBLING_WORKTREE = {
  id: 'repo-shopscout::/work/main',
  repoId: SHOPSCOUT.id,
  branch: 'refs/heads/main',
  linkedPR: null
}
// Runewright #18's worktree and branch (rounds/8/screen/0306.yml)
const FORMATION_WORKTREE = {
  id: 'repo-runewright::/work/share-layouts-lead',
  repoId: RUNEWRIGHT.id,
  branch: 'refs/heads/fix/pasted-formation-ids',
  linkedPR: null
}

// the person's Needs you rows, word for word
const SHOPSCOUT_QUESTION: AskQuestion = {
  id: 'next',
  type: 'select',
  question: 'PR #15 (Shopping mode, first slice) is open and not merged. What should happen next?',
  options: [
    { value: 'try', label: 'Try it with live data before merging' },
    { value: 'merge', label: "Good as is, I'll merge it" }
  ]
}
const RUNEWRIGHT_QUESTION: AskQuestion = {
  id: 'merge',
  type: 'select',
  question:
    'The bug was real: pasted formation text with huge numbers could leave a saved formation the game cannot read back.',
  options: [
    { value: 'squash', label: 'Squash-merge it' },
    { value: 'leave', label: 'Leave it open' }
  ]
}

function mergeQuestion(about: unknown, question: AskQuestion = SHOPSCOUT_QUESTION): AskSpec {
  const validation = validateAskSpec({
    ...(about === undefined ? {} : { about }),
    questions: [question]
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
    checksStatus: state === 'open' ? 'pending' : 'success',
    updatedAt: '2026-12-23T02:57:00Z',
    mergeable: state === 'open' ? 'MERGEABLE' : 'UNKNOWN',
    headSha: 'sha-15'
  }
}

function cacheOf(pr: PRInfo, fetchedAt: number): PullRequestCache {
  return { 'repo-shopscout::zpyoung/feat-shopping-mode-first-slice': { data: pr, fetchedAt } }
}

const ABOUT_15 = { pullRequest: 15, decision: 'merge' }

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
    const source = new PullRequestSource({
      ledger: () => ledger,
      listWorktrees: async () => [SHOPPING_WORKTREE, SIBLING_WORKTREE, FORMATION_WORKTREE],
      readRepos: () => [SHOPSCOUT, RUNEWRIGHT],
      now: () => 9_000,
      onPullRequestMerged: (merged) => {
        settleAsksOfEndedPullRequest(registry, merged)
      }
    })
    return { source, ledger }
  }

  async function ask(
    registry: AskRegistry,
    worktreeId: string,
    about: unknown,
    requestId: string,
    question?: AskQuestion
  ) {
    const { askId } = await registry.register(
      mergeQuestion(about, question),
      { paneKey: `pane:${requestId}`, worktreeId },
      { requestId }
    )
    return askId
  }

  function recheckWith(
    registry: AskRegistry,
    seen: (asked: AskedPullRequest) => { state: PRInfo['state']; fetchedAt: number } | null
  ) {
    const looked: AskedPullRequest[] = []
    const recheck = new AskedPullRequestRecheck(
      () => registry,
      async (asked) => {
        looked.push(asked)
        return seen(asked)
      }
    )
    return { recheck, looked }
  }

  it("ends the asker's wait once the PR it asked about is merged on its page", async () => {
    const registry = new AskRegistry(db)
    const events: AskRegistryEvent[] = []
    registry.onAskChanged((event) => events.push(event))
    const { source } = host(registry)
    const asked = await ask(registry, SHOPPING_WORKTREE.id, ABOUT_15, 'shopscout-15')
    const fromSibling = await ask(registry, SIBLING_WORKTREE.id, ABOUT_15, 'shopscout-15-main')
    const untagged = await ask(registry, SHOPPING_WORKTREE.id, undefined, 'untagged')
    const otherRepo = await ask(registry, FORMATION_WORKTREE.id, ABOUT_15, 'runewright-15')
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
    const asked = await ask(before, SHOPPING_WORKTREE.id, ABOUT_15, 'restart')

    const registry = new AskRegistry(db)
    await host(registry).source.observe(cacheOf(shoppingPR('merged'), 2))

    expect(db.getAsk(asked)).toMatchObject({ status: 'unavailable' })
    expect(registry.listOpen()).toEqual([])
  })

  it('leaves the question open when the cache holds the PR as closed from before it was asked', async () => {
    const registry = new AskRegistry(db)
    const asked = await ask(registry, SHOPPING_WORKTREE.id, ABOUT_15, 'reopened')

    await host(registry).source.observe(cacheOf(shoppingPR('closed'), Date.now() - 60_000))

    expect(registry.listOpen().map((open) => open.askId)).toEqual([asked])
  })

  it('looks the PR up by number when no window has cached it, and settles once it merged', async () => {
    const registry = new AskRegistry(db)
    const asked = await ask(registry, SHOPPING_WORKTREE.id, ABOUT_15, 'uncached')
    const waiting = registry.waitChunk(asked, 60_000, new AbortController().signal)
    const { recheck, looked } = recheckWith(registry, () => ({
      state: 'merged',
      fetchedAt: Date.now()
    }))

    await recheck.sweep()

    expect(looked).toEqual([{ repoId: SHOPSCOUT.id, number: 15 }])
    await expect(waiting).resolves.toMatchObject({
      status: 'unavailable',
      reason: 'overtaken: pull request #15 was merged, so this question no longer needs an answer'
    })
  })

  it('settles a question asked from a sibling worktree without raising a PR update for its branch', async () => {
    const registry = new AskRegistry(db)
    const { source, ledger } = host(registry)
    await source.observe({})
    const asked = await ask(registry, SIBLING_WORKTREE.id, ABOUT_15, 'sibling')
    const { recheck } = recheckWith(registry, () => ({ state: 'merged', fetchedAt: Date.now() }))

    await recheck.sweep()

    expect(db.getAsk(asked)).toMatchObject({ status: 'unavailable' })
    expect(
      ledger
        .snapshot()
        .filter((item) => ['ci-failing', 'pr-ready', 'pr-merged'].includes(item.kind))
    ).toEqual([])
  })

  it("settles Runewright #18's squash-merge question when the lookup finds it merged", async () => {
    const registry = new AskRegistry(db)
    const asked = await ask(
      registry,
      FORMATION_WORKTREE.id,
      { pullRequest: 18, decision: 'merge' },
      'runewright-18',
      RUNEWRIGHT_QUESTION
    )
    const shopping = await ask(registry, SHOPPING_WORKTREE.id, ABOUT_15, 'shopscout-15')
    const { recheck } = recheckWith(registry, (target) =>
      target.number === 18 ? { state: 'merged', fetchedAt: Date.now() } : null
    )

    await recheck.sweep()

    expect(db.getAsk(asked)).toMatchObject({ status: 'unavailable' })
    expect(registry.listOpen().map((open) => open.askId)).toEqual([shopping])
  })

  it('settles on a close only when the lookup was made after the question was asked', async () => {
    const registry = new AskRegistry(db)
    const asked = await ask(registry, SHOPPING_WORKTREE.id, ABOUT_15, 'closed')
    let fetchedAt = Date.now() - 60_000
    const { recheck } = recheckWith(registry, () => ({ state: 'closed', fetchedAt }))

    await recheck.sweep()
    expect(registry.listOpen().map((open) => open.askId)).toEqual([asked])

    fetchedAt = Date.now() + 1_000
    await recheck.sweep()
    await expect(registry.waitChunk(asked, 1, new AbortController().signal)).resolves.toMatchObject(
      {
        status: 'unavailable',
        reason: 'overtaken: pull request #15 was closed, so this question no longer needs an answer'
      }
    )
  })
})
