import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { snapshotFromPR } from '../../../shared/bots/bot-pr-events'
import { botTemplate } from '../../../shared/bots/bot-templates'
import type { PRInfo } from '../../../shared/github/pull-request-types'
import {
  structuredAgentSessionPaneKey,
  structuredAgentSessionTabId
} from '../../../shared/structured-agent-session-projection'
import {
  BILLING_WORKTREE,
  createGateHarness,
  type GateHarness
} from '../../avatar/avatar-gate.test-fixture'
import { AvatarGateError } from '../../avatar/avatar-gate-contract'
import { AVATAR_LOCAL_HOST_ID } from '../../avatar/avatar-rpc-port'
import { BotDatabase } from '../bot-database'
import { BotRuntime } from '../bot-runtime'
import { BotStore } from '../bot-store'
import type { BotTrigger } from '../bot-trigger-queue'
import { BotVerbRunner } from '../bot-verb-runner'
import { BotPRAccess } from './bot-pr-access'
import { BotPRChannel } from './bot-pr-channel'
import type { BotPRRepo, BotPRWorktree } from './bot-pr-worktrees'
import type { BotOwnerAgentRow, BotSessionTurn } from './bot-session-access'

// This file does NOT verify Shepherd policy. SC-20 to SC-35 in the spec are instructions in the
// pr-shepherd template; no code path here counts nudges, reads READY/NOT READY, or runs the
// 30-minute timer, and no test below pretends to be a bot making those choices. What is pinned
// here is only the production wiring (real BotStore, BotRuntime, BotPRChannel, BotPRAccess and
// BotVerbRunner behind the avatar gate) for three code floors: the draft merge refusal, the
// typing hold, and the per-session message rate. Component-level coverage of the same floors
// lives in avatar-gate-pr-verbs.test.ts and bot-pr-merge.test.ts; the template text itself is
// pinned in bot-templates.test.ts. Whether a real Shepherd follows the template end to end is
// the isolated-profile dogfood in QRK-657, which needs a real model and account. Host
// boundaries stubbed here: GitHub reads, the owner's agent rows, and the fake RPC merge preview.

const URL = 'https://github.com/example/billing/pull/812'
const HEAD_A = `a41c9e2${'0'.repeat(33)}`
const OWNER_CHAT = 'claude_9f0e5a1c-0000-4000-8000-000000000001'
const MIN = 60_000
const BOT_ID = 'bot_shepherd'
const HEAD_MOVED_ERROR = 'This pull request changed since you loaded it.'

const homes: string[] = []
const databases: BotDatabase[] = []
afterEach(() => {
  for (const database of databases.splice(0)) {
    database.close()
  }
  for (const home of homes.splice(0)) {
    rmSync(home, { recursive: true, force: true })
  }
})

type PROverrides = {
  number?: number
  title?: string
  state?: PRInfo['state']
  checksStatus?: PRInfo['checksStatus']
  updatedAt?: string
  mergeable?: PRInfo['mergeable']
  headSha?: string
  headRefName?: string
  authorLogin?: string
  checksSummary?: PRInfo['checksSummary']
  reviewDecision?: PRInfo['reviewDecision']
  url?: string
}

function prInfo(overrides: PROverrides = {}): PRInfo {
  return {
    number: 812,
    title: 'Fix login',
    state: 'open',
    url: URL,
    checksStatus: 'failure',
    updatedAt: '',
    mergeable: 'MERGEABLE',
    headSha: HEAD_A,
    headRefName: 'fix-login',
    authorLogin: 'me',
    ...overrides
  }
}
async function callSignature(verb: string, args: object) {
  void verb
  void args
  return null as unknown
}
async function ingestSignature(overrides?: PROverrides, hasWorktree?: boolean) {
  void overrides
  void hasWorktree
}
type CallFn = typeof callSignature
type IngestFn = typeof ingestSignature

type World = {
  store: BotStore
  harness: GateHarness
  delivered: BotTrigger[]
  pr: PRInfo
  worktrees: BotPRWorktree[]
  rows: BotOwnerAgentRow[]
  personInputAt: number | null
  now: () => number
  setOwner: (state: BotOwnerAgentRow['state'], idleMin: number) => void
  setTyping: (agoMin: number | null) => void
  ingest: IngestFn
  call: CallFn
  item: () => { id: string; status: string; waitingOn: string | null }
  allowMerge: () => void
  stubMergePreview: () => void
}
function makeWorld(withWorktree = true): World {
  let now = 1_765_000_000_000
  const home = mkdtempSync(join(tmpdir(), 'quirky-shepherd-scenarios-'))
  homes.push(home)
  const database = new BotDatabase(':memory:')
  databases.push(database)
  const store = new BotStore(database, () => now)
  const template = botTemplate('pr-shepherd')
  if (template === null) {
    throw new Error('no pr-shepherd template')
  }
  store.saveBot({
    id: BOT_ID,
    name: template.name,
    instructions: template.instructions,
    channels: template.channels,
    schedule: null,
    template: 'pr-shepherd',
    model: null,
    paused: false,
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null
  })
  let minted = 0
  const runtime = new BotRuntime({
    store,
    now: () => now,
    warn: () => {},
    launcher: {
      ensureHome: async () => ({
        folderWorkspaceId: 'bot-home',
        workspaceKey: 'folder:bot-home',
        folderPath: home
      }),
      mintSessionId: () => `session-${++minted}`,
      launch: async () => ({ tabId: null }),
      send: async () => true,
      close: async () => {},
      retireIdle: async () => {},
      lastReply: async () => null
    },
    avatar: {
      logUpdate: () => {},
      raise: async () => {},
      orphaned: () => {},
      isLive: async () => false,
      cancelAsks: () => {}
    },
    toolProfile: () => {
      throw new Error('unexpected profile request')
    },
    toolFreeProfile: () => {
      throw new Error('unexpected profile request')
    },
    isBotHomeLocation: () => false
  })
  const delivered: BotTrigger[] = []
  const deliver = runtime.deliver.bind(runtime)
  runtime.deliver = async (trigger) => {
    delivered.push(trigger)
    return deliver(trigger)
  }
  const channel = new BotPRChannel({
    runtime,
    viewerLogin: async () => 'me',
    now: () => now
  })
  const repo: BotPRRepo = {
    id: 'repo-billing',
    path: '/work/billing',
    kind: 'git',
    connectionId: null
  }
  const worktreeRow: BotPRWorktree = {
    id: BILLING_WORKTREE,
    repoId: 'repo-billing',
    path: '/work/billing',
    branch: 'fix-login',
    isMainWorktree: false,
    lastActivityAt: 0,
    linkedPRNumber: 812,
    cachedPR: { number: 812, state: 'open', url: URL, authorLogin: 'me' },
    cacheKey: 'repo-billing::fix-login'
  }
  const state = {
    pr: prInfo(),
    worktrees: withWorktree ? [worktreeRow] : [],
    rows: [] as BotOwnerAgentRow[],
    turns: [] as BotSessionTurn[],
    personInputAt: null as number | null
  }
  const prAccess = new BotPRAccess({
    store,
    resolve: {
      repos: () => [repo],
      worktrees: async () => state.worktrees,
      repoSlug: async () => ({ owner: 'example', repo: 'billing' }),
      readPR: async () => state.pr
    },
    session: {
      agentRows: async () => [{ worktreeId: BILLING_WORKTREE, agents: state.rows }],
      terminalHandle: () => null,
      chatRunning: () => true,
      isGatedSession: () => false,
      isGatedWorkspace: () => false,
      lastPersonInputAt: async () => state.personInputAt,
      lastSessionMessage: (key) => store.lastSessionMessage(key),
      botName: (botId) => store.getBot(botId)?.name ?? 'Shepherd',
      readChat: async (_sessionId, limit) => state.turns.slice(-limit),
      readTerminal: async () => ''
    },
    viewerLogin: async () => 'me',
    merge: async () => ({ ok: true }),
    headMovedError: HEAD_MOVED_ERROR,
    now: () => now
  })
  const openAskByItem = new Map()
  const runner = new BotVerbRunner(
    runtime,
    {
      ask: async () => ({ askId: 'ask-1' }),
      openAsks: (itemId) => {
        const askId = openAskByItem.get(itemId)
        return askId === undefined ? [] : [askId]
      }
    },
    () => {},
    undefined,
    () => now,
    undefined,
    prAccess
  )
  const harness = createGateHarness(null, { bots: { ...runner.gatePort(), prs: prAccess } })
  harness.agent.now = now
  const currentItem = () => {
    const found = store.listOpenItems(BOT_ID).find((candidate) => candidate.prKey === URL)
    if (found === undefined) {
      throw new Error('no open PR item')
    }
    return found
  }
  const botSession = () => {
    const item = currentItem()
    const chat = item.chatId === null ? null : store.getChat(item.chatId)
    if (chat === null || chat.sessionId === null) {
      throw new Error('no bot chat session')
    }
    return chat.sessionId
  }
  return {
    store,
    harness,
    delivered,
    get pr() {
      return state.pr
    },
    worktrees: state.worktrees,
    rows: state.rows,
    get personInputAt() {
      return state.personInputAt
    },
    now: () => now,
    setOwner: (ownerState, idleMin) => {
      state.rows = [
        {
          paneKey: structuredAgentSessionPaneKey(
            structuredAgentSessionTabId(OWNER_CHAT),
            OWNER_CHAT
          ),
          parentPaneKey: null,
          state: ownerState,
          agentType: 'claude',
          displayName: 'Fix login redirect loop',
          taskTitle: null,
          toolName: null,
          stateStartedAt: now - idleMin * MIN,
          updatedAt: now,
          lastAssistantMessage: null
        }
      ]
    },
    setTyping: (agoMin) => {
      state.personInputAt = agoMin === null ? null : now - agoMin * MIN
      harness.agent.presence = { lastPersonInputAt: state.personInputAt, focused: false }
    },
    ingest: async (overrides = {}, hasWorktree = withWorktree) => {
      state.pr = prInfo(overrides)
      const snapshot = snapshotFromPR(state.pr, hasWorktree)
      if (snapshot === null) {
        throw new Error('bad PR fixture')
      }
      await channel.ingest(snapshot, state.pr)
    },
    call: async (verb, args) => {
      const out = await harness.gate.invoke(botSession(), { verb, args })
      return out.result
    },
    item: () => {
      const found = currentItem()
      return { id: found.id, status: found.status, waitingOn: found.waitingOn }
    },
    allowMerge: () => {
      harness.stores.rules.add(
        {
          text: 'merge my green PRs',
          kind: 'action',
          action: { verb: 'hostedReview.merge', effect: 'allow' },
          scope: { kind: 'bot', id: BOT_ID }
        },
        'user'
      )
    },
    stubMergePreview: () => {
      harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'hostedReview.merge', () => ({
        status: 'needs_confirmation',
        preview: {
          url: URL,
          headSha: state.pr.headSha,
          action: 'merge',
          mergeMethod: 'squash'
        }
      }))
    }
  }
}
async function gateError(run: () => unknown) {
  let error: unknown = null
  try {
    await run()
  } catch (caught) {
    error = caught
  }
  if (!(error instanceof AvatarGateError)) {
    throw new Error(`expected an AvatarGateError, got ${String(error)}`)
  }
  return error
}

function say(w: World, text: string, note: string) {
  return w.call('bot_session_message', { pr: URL, itemId: w.item().id, text, note })
}

function mergeCall(w: World, headSha: string) {
  return w.call('bot_pr_merge', { pr: URL, itemId: w.item().id, headSha })
}

describe('PR bot verbs: code floors, not Shepherd policy', () => {
  it('refuses to merge a draft PR even under an allow rule, before any merge call', async () => {
    const w = makeWorld()
    w.setOwner('waiting', 11)
    await w.ingest({ state: 'draft', checksStatus: 'failure' })
    w.allowMerge()
    w.stubMergePreview()
    const error = await gateError(() => mergeCall(w, HEAD_A.slice(0, 7)))
    expect(error.detail).toMatchObject({ reason: 'draft' })
    expect(w.harness.rpc.calls.some(({ method }) => method === 'hostedReview.mergePinned')).toBe(
      false
    )
  })

  it('holds a bot message while the person typed in the owning session 2 minutes ago', async () => {
    const w = makeWorld()
    w.setOwner('waiting', 11)
    w.setTyping(2)
    await w.ingest({ state: 'open', checksStatus: 'failure' })
    expect(
      await say(
        w,
        'Heads up: e2e smoke is failing on PR #812.',
        'Messaged owner about failing check'
      )
    ).toMatchObject({ status: 'held', reason: 'user-active' })
    expect(w.harness.agent.sent).toEqual([])
  })

  it('sends one bot message under the bot header, records it, and refuses an immediate second', async () => {
    const w = makeWorld()
    w.setOwner('waiting', 11)
    await w.ingest({ state: 'open', checksStatus: 'failure' })
    expect(
      await say(
        w,
        'Heads up: e2e smoke is failing on PR #812.',
        'Messaged owner about failing check'
      )
    ).toMatchObject({ status: 'sent' })
    expect(w.harness.agent.sent).toHaveLength(1)
    expect(w.harness.agent.sent[0]?.speaker?.header).toContain('From your bot')
    expect(w.store.lastSessionMessage(`chat:${OWNER_CHAT}`)?.botId).toBe(BOT_ID)
    const refused = await gateError(() => say(w, 'Still failing.', 'Messaged owner again'))
    expect(refused.detail).toMatchObject({ reason: 'session-rate' })
    expect(w.harness.agent.sent).toHaveLength(1)
  })
})
