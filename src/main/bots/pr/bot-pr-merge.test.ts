import { describe, expect, it } from 'vitest'
import { findBotVerb } from '../../../shared/bots/bot-verbs'
import type { PRInfo } from '../../../shared/github/pull-request-types'
import { AvatarGateError } from '../../avatar/avatar-gate'
import type { CallFrame } from '../../avatar/avatar-gate-services'
import { BILLING_WORKTREE, createGateHarness } from '../../avatar/avatar-gate.test-fixture'
import { AvatarRpcCallError, AVATAR_LOCAL_HOST_ID } from '../../avatar/avatar-rpc-port'
import { BotPRAccess } from './bot-pr-access'
import { pinBotPRMerge, runPinnedBotPRMerge, type BotPRMergeDeps } from './bot-pr-merge'
import type { ResolvedBotPR } from './bot-pr-resolve'

const URL = 'https://github.com/example/billing/pull/812'
const HEAD = 'a'.repeat(40)
// stands in for mergePR's head-moved text; the access layer is told which string that is
const PR_HEAD_MOVED_MERGE_ERROR = 'This pull request changed since you loaded it.'

function info(overrides: Partial<PRInfo> = {}): PRInfo {
  return {
    number: 812,
    title: 'Fix billing',
    state: 'open',
    url: URL,
    checksStatus: 'success',
    updatedAt: '',
    mergeable: 'MERGEABLE',
    headSha: HEAD,
    authorLogin: 'me',
    ...overrides
  }
}

function resolved(withWorktree: boolean, pr = info()): ResolvedBotPR {
  return {
    key: URL,
    number: 812,
    repo: { id: 'repo-billing', path: '/work/billing', kind: 'git', connectionId: null },
    pr,
    worktrees: withWorktree
      ? [
          {
            id: BILLING_WORKTREE,
            repoId: 'repo-billing',
            path: '/work/billing',
            branch: 'fix-billing',
            isMainWorktree: false,
            lastActivityAt: 0,
            linkedPRNumber: 812,
            cachedPR: null,
            cacheKey: 'repo-billing::fix-billing'
          }
        ]
      : []
  }
}

function setup(fresh: () => PRInfo) {
  const harness = createGateHarness(null)
  const verb = findBotVerb('bot_pr_merge')
  if (verb === undefined) {
    throw new Error('bot_pr_merge is missing')
  }
  const frame: CallFrame = {
    sessionId: 'bot-session',
    turn: null,
    verb,
    hostId: AVATAR_LOCAL_HOST_ID,
    target: null,
    dryRun: false
  }
  const merges: { method: string; headSha: string }[] = []
  let mergeResult: Awaited<ReturnType<BotPRMergeDeps['mergeWithoutWorktree']>> = { ok: true }
  const deps: BotPRMergeDeps = {
    readPR: async () => fresh(),
    mergeWithoutWorktree: async (_pr, method, headSha) => {
      merges.push({ method, headSha })
      return mergeResult
    }
  }
  harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'hostedReview.merge', () => ({
    status: 'needs_confirmation',
    preview: { url: URL, headSha: fresh().headSha, action: 'merge', mergeMethod: 'squash' }
  }))
  return {
    harness,
    frame,
    deps,
    merges,
    failMerge: (result: typeof mergeResult) => {
      mergeResult = result
    }
  }
}

async function refusalReason(promise: Promise<unknown>): Promise<unknown> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught
  )
  if (!(error instanceof AvatarGateError)) {
    throw new Error(`expected an AvatarGateError, got ${String(error)}`)
  }
  return error.detail?.reason
}

describe('pinned bot merges (SC-15)', () => {
  it('refuses a head that moved before any merge call', async () => {
    const world = setup(() => info({ headSha: 'b'.repeat(40) }))
    const pin = pinBotPRMerge(world.harness.gate, world.frame, world.deps, {
      pr: resolved(true),
      headSha: HEAD.slice(0, 7)
    })
    expect(await refusalReason(pin)).toBe('head-moved')
    expect(world.harness.rpc.calls.map(({ method }) => method)).toEqual([])
  })

  it('names a failed pinned merge by a fresh read: a moved head, a changed action, or the provider', async () => {
    let head = HEAD
    const world = setup(() => info({ headSha: head }))
    const pr = resolved(true)
    const pin = await pinBotPRMerge(world.harness.gate, world.frame, world.deps, {
      pr,
      headSha: HEAD
    })
    const failWith = (message: string) =>
      world.harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'hostedReview.mergePinned', () => {
        throw new AvatarRpcCallError('runtime_error', message)
      })

    failWith('The review, commit or merge method changed after approval.')
    head = 'c'.repeat(40)
    expect(
      await refusalReason(runPinnedBotPRMerge(world.harness.gate, world.frame, world.deps, pr, pin))
    ).toBe('head-moved')

    head = HEAD
    expect(
      await refusalReason(runPinnedBotPRMerge(world.harness.gate, world.frame, world.deps, pr, pin))
    ).toBe('action-changed')

    failWith('At least 1 approving review is required by reviewers with write access.')
    expect(
      await refusalReason(runPinnedBotPRMerge(world.harness.gate, world.frame, world.deps, pr, pin))
    ).toBe('provider-error')
    expect(
      world.harness.rpc.calls.filter(({ method }) => method === 'hostedReview.mergePinned')
    ).toHaveLength(3)
  })
})

describe('merging a PR with no worktree (SC-35)', () => {
  it('needs an open, green, mergeable PR and merges at its full head', async () => {
    const cases: [Partial<PRInfo>, string][] = [
      [{ mergeable: 'UNKNOWN' }, 'mergeability-unknown'],
      [{ mergeable: 'CONFLICTING' }, 'conflict'],
      [{ checksStatus: 'failure' }, 'checks-not-green'],
      [{ state: 'draft' }, 'draft']
    ]
    for (const [overrides, reason] of cases) {
      const world = setup(() => info(overrides))
      expect(
        await refusalReason(
          pinBotPRMerge(world.harness.gate, world.frame, world.deps, { pr: resolved(false) })
        ),
        reason
      ).toBe(reason)
    }
    const world = setup(() => info())
    const pr = resolved(false)
    const pin = await pinBotPRMerge(world.harness.gate, world.frame, world.deps, {
      pr,
      headSha: HEAD.slice(0, 7)
    })
    expect(await runPinnedBotPRMerge(world.harness.gate, world.frame, world.deps, pr, pin)).toEqual(
      {
        status: 'merged',
        headSha: HEAD,
        method: 'squash'
      }
    )
    expect(world.merges).toEqual([{ method: 'squash', headSha: HEAD }])

    world.failMerge({ ok: false, error: PR_HEAD_MOVED_MERGE_ERROR, headMoved: true })
    expect(
      await refusalReason(runPinnedBotPRMerge(world.harness.gate, world.frame, world.deps, pr, pin))
    ).toBe('head-moved')
    expect(world.merges).toHaveLength(2)
  })

  it("reads GitHub's head-moved refusal as head-moved", async () => {
    const access = new BotPRAccess({
      store: {
        getItem: () => null,
        getBot: () => null,
        addActivity: () => {
          throw new Error('unexpected activity')
        },
        lastSessionMessage: () => null,
        recordSessionMessage: () => {}
      },
      resolve: {
        repos: () => [],
        worktrees: async () => [],
        repoSlug: async () => null,
        readPR: async () => null
      },
      session: {
        agentRows: async () => [],
        terminalHandle: () => null,
        chatRunning: () => false,
        isGatedSession: () => false,
        isGatedWorkspace: () => false,
        lastPersonInputAt: async () => null,
        lastSessionMessage: () => null,
        botName: () => 'Shepherd',
        readChat: async () => [],
        readTerminal: async () => ''
      },
      viewerLogin: async () => 'me',
      merge: async () => ({ ok: false, error: PR_HEAD_MOVED_MERGE_ERROR }),
      headMovedError: PR_HEAD_MOVED_MERGE_ERROR
    })
    expect(await access.mergeWithoutWorktree(resolved(false), 'squash', HEAD)).toEqual({
      ok: false,
      error: PR_HEAD_MOVED_MERGE_ERROR,
      headMoved: true
    })
  })
})
