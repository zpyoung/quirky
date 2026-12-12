import { describe, expect, it } from 'vitest'
import type { RuleScope } from '../../shared/avatar/avatar-types'
import type { BotItem, BotSessionRole } from '../../shared/bots/bot-types'
import { findBotVerb } from '../../shared/bots/bot-verbs'
import type { PRInfo } from '../../shared/github/pull-request-types'
import { botMessageSource } from '../bots/pr/bot-pr-access'
import type { ResolvedBotPR } from '../bots/pr/bot-pr-resolve'
import type { BotOwner } from '../bots/pr/bot-session-access'
import { sendAvatarAgentMessage } from './avatar-agent-send'
import { AvatarGateError } from './avatar-gate'
import type { GateBotPort, GateBotPRPort } from './avatar-gate-bots'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'
import { BILLING_WORKTREE, createGateHarness, type GateHarness } from './avatar-gate.test-fixture'
import { fakeHost, NOW } from './avatar-runtime.test-fixture'

const BOT_SESSION = 'bot-session'
const URL = 'https://github.com/example/billing/pull/812'
const HEAD = `a41c9e2${'0'.repeat(33)}`

async function gateError(promise: Promise<unknown>): Promise<AvatarGateError> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught
  )
  if (!(error instanceof AvatarGateError)) {
    throw new Error(`expected an AvatarGateError, got ${String(error)}`)
  }
  return error
}

type World = {
  pr: PRInfo
  worktrees: string[]
  owner: BotOwner | null
  rates: Map<string, { botId: string; at: number }>
  activity: { itemId: string; kind: string; text: string }[]
  resolved: string[]
  merged: { method: string; headSha: string }[]
}

function newWorld(overrides: Partial<World> = {}): World {
  return {
    pr: {
      number: 812,
      title: 'Fix login',
      state: 'open',
      url: URL,
      checksStatus: 'success',
      updatedAt: '',
      mergeable: 'MERGEABLE',
      headSha: HEAD,
      authorLogin: 'me'
    },
    worktrees: [BILLING_WORKTREE],
    owner: chatOwner(),
    rates: new Map(),
    activity: [],
    resolved: [],
    merged: [],
    ...overrides
  }
}

function chatOwner(): BotOwner {
  return {
    kind: 'chat',
    target: { kind: 'chat', sessionId: 'chat-owner' },
    targetKey: 'chat:chat-owner',
    label: 'Fix login redirect loop',
    worktreeId: BILLING_WORKTREE,
    state: 'waiting',
    stateSince: 0,
    lastActivityAt: 0,
    toolName: null,
    live: true,
    lastAssistantMessage: null
  }
}

function terminalOwner(): BotOwner {
  return {
    ...chatOwner(),
    kind: 'terminal',
    target: { kind: 'terminal', handle: 'term-owner' },
    targetKey: `terminal:${BILLING_WORKTREE}:pane-1`,
    label: 'claude'
  }
}

function openItem(botId: string): BotItem {
  return {
    id: 'bitm_1',
    botId,
    number: 1,
    title: 'PR #812: Fix login',
    askedBy: 'pull-request',
    status: 'working',
    waitingOn: null,
    question: null,
    chatId: 'bchat_1',
    turns: 0,
    rewakes: 0,
    cappedAt: null,
    closeNote: null,
    prKey: URL,
    createdAt: 0,
    updatedAt: 0,
    closedAt: null
  }
}

function prPort(world: World): GateBotPRPort {
  const resolved = (): ResolvedBotPR => ({
    key: URL,
    number: 812,
    repo: { id: 'repo-billing', path: '/work/billing', kind: 'git', connectionId: null },
    pr: world.pr,
    worktrees: world.worktrees.map((id) => ({
      id,
      repoId: 'repo-billing',
      path: '/work/billing',
      branch: 'fix-login',
      isMainWorktree: false,
      lastActivityAt: 0,
      linkedPRNumber: 812,
      cachedPR: null,
      cacheKey: 'repo-billing::fix-login'
    }))
  })
  return {
    resolve: async (ref) => {
      world.resolved.push(ref)
      return ref === URL ? resolved() : null
    },
    readPR: async () => world.pr,
    mergeWithoutWorktree: async (_pr, method, headSha) => {
      world.merged.push({ method, headSha })
      return { ok: true }
    },
    viewerLogin: async () => 'me',
    owner: async () => world.owner,
    openItem: (role: BotSessionRole, itemId: string) =>
      itemId === 'bitm_1' && (role.origin === 'owner' || role.chatId === 'bchat_1')
        ? openItem(role.botId)
        : null,
    activity: (itemId, kind, text) => {
      world.activity.push({ itemId, kind, text })
    },
    lastSessionMessage: (key) => world.rates.get(key) ?? null,
    recordSessionMessage: (key, botId, at) => {
      world.rates.set(key, { botId, at })
    },
    botSource: (role) => botMessageSource('Shepherd', role.sessionId)
  }
}

function botPort(
  world: World,
  options: { botId?: string; outsider?: { sender: string; text: string } } = {}
): GateBotPort {
  const base = { botId: options.botId ?? 'bot_shepherd', chatId: 'bchat_1' }
  const role: BotSessionRole =
    options.outsider === undefined
      ? { ...base, origin: 'owner' }
      : { ...base, origin: 'outsider', outsider: options.outsider }
  return {
    roleOf: (sessionId) => (sessionId === BOT_SESSION ? role : null),
    isRunnable: () => true,
    botName: () => 'Shepherd',
    ownsTarget: () => false,
    touchTarget: () => {},
    prs: prPort(world),
    run: async (verb) => ({ ran: verb })
  }
}

function message(harness: GateHarness, text = 'PR #812 has 2 failing checks. Please fix them.') {
  return harness.gate.invoke(BOT_SESSION, {
    verb: 'bot_session_message',
    args: { pr: URL, itemId: 'bitm_1', text, note: 'Nudged the owner (1 of 3)' }
  })
}

function refuseMessage(harness: GateHarness, scope: RuleScope): void {
  harness.stores.rules.add(
    {
      text: 'never nudge this owner',
      kind: 'action',
      action: { verb: 'bot_session_message', effect: 'refuse' },
      scope
    },
    'user'
  )
}

function allowMerge(harness: GateHarness, scope: RuleScope): void {
  harness.stores.rules.add(
    {
      text: 'merge my green PRs',
      kind: 'action',
      action: { verb: 'hostedReview.merge', effect: 'allow' },
      scope
    },
    'user'
  )
}

function mergePreview(harness: GateHarness, preview: Record<string, unknown> = {}) {
  harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'hostedReview.merge', () => ({
    status: 'needs_confirmation',
    preview: { url: URL, headSha: HEAD, action: 'merge', mergeMethod: 'squash', ...preview }
  }))
}

function merge(
  harness: GateHarness,
  args: Record<string, unknown> = { headSha: HEAD.slice(0, 7) }
) {
  return harness.gate.invoke(BOT_SESSION, {
    verb: 'bot_pr_merge',
    args: { pr: URL, itemId: 'bitm_1', ...args }
  })
}

describe('a bot messaging the owning session', () => {
  it('sends the bare text under the bot header, attributed to the bot (SC-9)', async () => {
    const world = newWorld()
    const harness = createGateHarness(null, { bots: botPort(world) })
    expect(await message(harness)).toMatchObject({ result: { status: 'sent' } })
    expect(harness.agent.sent).toEqual([
      {
        sessionId: 'chat-owner',
        text: 'PR #812 has 2 failing checks. Please fix them.',
        speaker: {
          header: 'From your bot Shepherd:',
          from: expect.objectContaining({ kind: 'agent' })
        }
      }
    ])
    expect(world.activity).toContainEqual({
      itemId: 'bitm_1',
      kind: 'message',
      text: 'Nudged the owner (1 of 3)'
    })
    expect(world.rates.get('chat:chat-owner')?.botId).toBe('bot_shepherd')
  })

  it("lands in the owner's chat through the host's chat send with one bot header, signed by the bot (SC-9)", async () => {
    const host = fakeHost()
    const deps = {
      host: async () => host.host,
      avatarSessionId: () => 'claude_avatar_1',
      now: () => NOW
    }
    const world = newWorld()
    // the production agent port's sendChat, as avatar-authority wires it
    const harness = createGateHarness(null, {
      bots: botPort(world),
      sendChat: (sessionId, text, speaker) =>
        sendAvatarAgentMessage(deps, sessionId, text, undefined, speaker)
    })
    expect(await message(harness, 'Please push the fix.')).toMatchObject({
      result: { status: 'sent' }
    })
    expect(host.raw.send).toHaveBeenCalledTimes(1)
    const [, mutation] = host.raw.send.mock.calls[0]!
    const text = mutation.body.blocks[0]!.text
    expect(text).toBe('From your bot Shepherd:\nPlease push the fix.')
    expect(text.match(/From your bot /g)).toHaveLength(1)
    expect(text).not.toContain('From your avatar:')
    expect(mutation).toMatchObject({
      envelope: { sessionId: 'chat-owner' },
      body: { from: { kind: 'agent', senders: [{ name: 'Shepherd' }] } }
    })
    expect(JSON.stringify(mutation.body.from)).not.toContain('Avatar')
  })

  it("leaves the avatar's own chat message unchanged when no bot speaks", async () => {
    const host = fakeHost()
    await sendAvatarAgentMessage(
      { host: async () => host.host, avatarSessionId: () => 'claude_avatar_1', now: () => NOW },
      'chat-owner',
      'Hold the merge until QA signs off'
    )
    const [, mutation] = host.raw.send.mock.calls[0]!
    expect(mutation.body.blocks[0]!.text).toBe(
      'From your avatar:\nHold the merge until QA signs off'
    )
    expect(mutation.body.from).toMatchObject({
      kind: 'agent',
      senders: [{ name: 'Avatar', party: { quirkySessionId: 'claude_avatar_1' } }]
    })
  })

  it('writes to a terminal agent once, header first, after noting the write is not yours', async () => {
    const world = newWorld({ owner: terminalOwner() })
    const harness = createGateHarness(null, { bots: botPort(world) })
    await message(harness, 'Please push the fix.')
    const sends = harness.rpc.calls.filter(({ method }) => method === 'terminal.send')
    expect(sends.map(({ params }) => params)).toEqual([
      {
        terminal: 'term-owner',
        text: 'From your bot Shepherd:\nPlease push the fix.',
        requireAgentStatus: 'sendable'
      },
      { terminal: 'term-owner', enter: true, requireAgentStatus: 'sendable' }
    ])
    expect(harness.agent.terminalWrites).toEqual(['term-owner'])
  })

  it('refuses a terminal that is not taking input, and records no rate row', async () => {
    const world = newWorld({ owner: terminalOwner() })
    const harness = createGateHarness(null, { bots: botPort(world) })
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'terminal.send', () => ({ send: { accepted: false } }))
    expect((await gateError(message(harness))).code).toBe('avatar_state_changed')
    expect(world.rates.size).toBe(0)
  })

  it('holds while you typed there 2 minutes ago, without a floor ask (SC-10)', async () => {
    const world = newWorld()
    const harness = createGateHarness(null, { bots: botPort(world) })
    harness.agent.presence = { lastPersonInputAt: harness.agent.now - 2 * 60_000, focused: false }
    expect(await message(harness)).toMatchObject({
      result: { status: 'held', reason: 'user-active' }
    })
    expect(harness.agent.sent).toEqual([])
    expect(harness.floor.holds).toEqual([])
    expect(world.activity.map(({ kind, text }) => [kind, text])).toEqual([
      ['held', 'Wanted to message the owner, but you typed in that chat 2 min ago.']
    ])
  })

  it('lets one bot message reach a session every 5 minutes, across bots (SC-11)', async () => {
    const world = newWorld()
    const first = createGateHarness(null, { bots: botPort(world) })
    const second = createGateHarness(null, { bots: botPort(world, { botId: 'bot_other' }) })
    await message(first)
    const refused = await gateError(message(second))
    expect(refused.code).toBe('avatar_verb_refused')
    expect(refused.detail).toMatchObject({ reason: 'session-rate' })
    expect(second.agent.sent).toEqual([])

    second.agent.now += 5 * 60_000
    expect(await message(second)).toMatchObject({ result: { status: 'sent' } })
  })

  it('sends exactly one of two concurrent messages to one session', async () => {
    const world = newWorld()
    const harness = createGateHarness(null, { bots: botPort(world) })
    const results = await Promise.allSettled([message(harness), message(harness)])
    expect(results.map(({ status }) => status).toSorted()).toEqual(['fulfilled', 'rejected'])
    expect(harness.agent.sent).toHaveLength(1)
  })

  it('takes only a PR, never a session id, and refuses a PR with no owning session (SC-12)', async () => {
    const world = newWorld({ owner: null })
    const harness = createGateHarness(null, { bots: botPort(world) })
    const byId = await gateError(
      harness.gate.invoke(BOT_SESSION, {
        verb: 'bot_session_message',
        args: { sessionId: 'avatar-session', itemId: 'bitm_1', text: 'hi', note: 'hi' }
      })
    )
    expect(byId.code).toBe('invalid_args')
    expect((await gateError(message(harness))).code).toBe('avatar_state_changed')
    expect(harness.agent.sent).toEqual([])
  })

  it('refuses a repo-scoped rule before any message, held activity or rate row', async () => {
    const world = newWorld()
    const harness = createGateHarness(null, { bots: botPort(world) })
    harness.agent.presence = { lastPersonInputAt: harness.agent.now - 2 * 60_000, focused: false }
    refuseMessage(harness, { kind: 'repo', id: 'repo-billing' })
    expect((await gateError(message(harness))).code).toBe('avatar_rule_refused')
    expect(harness.agent.sent).toEqual([])
    expect(world.rates.size).toBe(0)
    expect(world.activity).toEqual([])
  })

  it('keeps a bot-scoped rule refusing the message', async () => {
    const world = newWorld()
    const harness = createGateHarness(null, { bots: botPort(world) })
    refuseMessage(harness, { kind: 'bot', id: 'bot_shepherd' })
    expect((await gateError(message(harness))).code).toBe('avatar_rule_refused')
    expect(harness.agent.sent).toEqual([])
    expect(world.rates.size).toBe(0)
    expect(world.activity).toEqual([])
  })

  it("refuses a workstream-scoped rule in the PR worktree's context", async () => {
    const world = newWorld()
    const harness = createGateHarness(null, { bots: botPort(world) })
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'workstream.list', () => ({
      workstreams: [{ id: 'ws-billing' }]
    }))
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'workstream.get', () => ({
      workstream: { id: 'ws-billing', members: [{ workspaceKey: `worktree:${BILLING_WORKTREE}` }] }
    }))
    refuseMessage(harness, { kind: 'workstream', id: 'ws-billing' })
    expect((await gateError(message(harness))).code).toBe('avatar_rule_refused')
    expect(harness.agent.sent).toEqual([])
    expect(world.rates.size).toBe(0)
    expect(world.activity).toEqual([])
  })

  it("refuses a project-scoped rule in the PR worktree's context", async () => {
    const world = newWorld()
    const harness = createGateHarness(null, { bots: botPort(world) })
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'worktree.show', () => ({
      worktree: { id: BILLING_WORKTREE, repoId: 'repo-billing', projectId: 'proj-payments' }
    }))
    refuseMessage(harness, { kind: 'project', id: 'proj-payments' })
    expect((await gateError(message(harness))).code).toBe('avatar_rule_refused')
    expect(harness.agent.sent).toEqual([])
    expect(world.rates.size).toBe(0)
    expect(world.activity).toEqual([])
  })

  it('applies a project-scoped rule to a PR with no worktree, via its repo', async () => {
    const world = newWorld({ worktrees: [] })
    const harness = createGateHarness(null, { bots: botPort(world) })
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'project.list', () => ({
      projects: [{ id: 'proj-payments', sourceRepoIds: ['repo-billing'] }]
    }))
    refuseMessage(harness, { kind: 'project', id: 'proj-payments' })
    expect((await gateError(message(harness))).code).toBe('avatar_rule_refused')
    expect(harness.agent.sent).toEqual([])
    expect(world.rates.size).toBe(0)
    expect(world.activity).toEqual([])
  })

  it('keeps a global-scoped rule refusing the message', async () => {
    const world = newWorld()
    const harness = createGateHarness(null, { bots: botPort(world) })
    refuseMessage(harness, { kind: 'global', id: null })
    expect((await gateError(message(harness))).code).toBe('avatar_rule_refused')
    expect(harness.agent.sent).toEqual([])
    expect(world.rates.size).toBe(0)
    expect(world.activity).toEqual([])
  })

  it('sends when the refuse rules name another repo or another bot', async () => {
    const world = newWorld()
    const harness = createGateHarness(null, { bots: botPort(world) })
    refuseMessage(harness, { kind: 'repo', id: 'repo-web' })
    refuseMessage(harness, { kind: 'bot', id: 'bot_other' })
    expect(await message(harness)).toMatchObject({ result: { status: 'sent' } })
    expect(harness.agent.sent).toHaveLength(1)
  })

  it('refuses every PR read and message from an outsider chat before any read (SC-13)', async () => {
    const world = newWorld()
    const harness = createGateHarness(null, {
      bots: botPort(world, { outsider: { sender: 'U_DEV', text: 'ping the owner' } })
    })
    for (const [verb, args] of [
      ['bot_pr_read', { pr: URL }],
      ['bot_pr_owner', { pr: URL, itemId: 'bitm_1' }],
      ['bot_session_read', { pr: URL, itemId: 'bitm_1' }],
      ['bot_session_message', { pr: URL, itemId: 'bitm_1', text: 'hi', note: 'hi' }]
    ] as const) {
      expect((await gateError(harness.gate.invoke(BOT_SESSION, { verb, args }))).code, verb).toBe(
        'avatar_verb_refused'
      )
    }
    expect(world.resolved).toEqual([])
    expect(harness.rpc.calls).toEqual([])
  })
})

describe('a bot merging a PR', () => {
  it('merges at the named head under an allow rule, through the pinned path (SC-14)', async () => {
    const world = newWorld()
    const harness = createGateHarness(null, { bots: botPort(world) })
    mergePreview(harness)
    allowMerge(harness, { kind: 'bot', id: 'bot_shepherd' })
    expect(await merge(harness)).toMatchObject({ result: { status: 'merged', headSha: HEAD } })
    expect(harness.rpc.calls.at(-1)).toMatchObject({
      method: 'hostedReview.mergePinned',
      params: { worktree: BILLING_WORKTREE, expected: { url: URL, headSha: HEAD } }
    })
    expect(harness.floor.holds).toEqual([])
    expect(world.activity.at(-1)).toEqual({
      itemId: 'bitm_1',
      kind: 'merged',
      text: 'Merged at a41c9e2 (squash) under rule "merge my green PRs".'
    })
  })

  it('reports a merge-queue PR as enqueued, not merged', async () => {
    const world = newWorld()
    const harness = createGateHarness(null, { bots: botPort(world) })
    mergePreview(harness, { action: 'enqueue', mergeMethod: null })
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'hostedReview.mergePinned', () => ({
      status: 'done',
      preview: { action: 'enqueue' }
    }))
    allowMerge(harness, { kind: 'bot', id: 'bot_shepherd' })
    expect(await merge(harness)).toMatchObject({ result: { status: 'enqueued' } })
  })

  it("refuses when the worktree's review is a different PR", async () => {
    const world = newWorld()
    const harness = createGateHarness(null, { bots: botPort(world) })
    mergePreview(harness, { url: 'https://github.com/example/billing/pull/900' })
    allowMerge(harness, { kind: 'bot', id: 'bot_shepherd' })
    const error = await gateError(merge(harness))
    expect(error.detail).toMatchObject({ reason: 'review-mismatch' })
    expect(harness.rpc.calls.some(({ method }) => method === 'hostedReview.mergePinned')).toBe(
      false
    )
  })

  it('refuses without an allow rule, for a PR you did not author, and without a head (SC-16, SC-31)', async () => {
    const world = newWorld()
    const harness = createGateHarness(null, { bots: botPort(world) })
    mergePreview(harness)
    expect((await gateError(merge(harness))).code).toBe('avatar_merge_not_allowed')
    allowMerge(harness, { kind: 'bot', id: 'bot_shepherd' })
    expect((await gateError(merge(harness, {}))).code).toBe('invalid_args')
    world.pr = { ...world.pr, authorLogin: 'colleague' }
    expect((await gateError(merge(harness))).code).toBe('avatar_verb_refused')
    expect(harness.rpc.calls.some(({ method }) => method === 'hostedReview.mergePinned')).toBe(
      false
    )
    expect(findBotVerb('hostedReview.merge')).toBeUndefined()
  })

  it("keeps a workstream's refuse over a repo allow, as the worktree's own merge does", async () => {
    const world = newWorld()
    const harness = createGateHarness(null, { bots: botPort(world) })
    mergePreview(harness)
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'workstream.list', () => ({
      workstreams: [{ id: 'ws-billing' }]
    }))
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'workstream.get', () => ({
      workstream: { id: 'ws-billing', members: [{ workspaceKey: `worktree:${BILLING_WORKTREE}` }] }
    }))
    allowMerge(harness, { kind: 'repo', id: 'repo-billing' })
    harness.stores.rules.add(
      {
        text: 'never merge in billing workstream',
        kind: 'action',
        action: { verb: 'hostedReview.merge', effect: 'refuse' },
        scope: { kind: 'workstream', id: 'ws-billing' }
      },
      'user'
    )
    expect((await gateError(merge(harness))).code).toBe('avatar_rule_refused')
    expect(harness.rpc.calls.some(({ method }) => method === 'hostedReview.mergePinned')).toBe(
      false
    )
  })

  it("applies a project's refuse and its addIrreversible to a PR with no worktree, via its repo", async () => {
    const world = newWorld({ worktrees: [] })
    const harness = createGateHarness(null, { bots: botPort(world) })
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'project.list', () => ({
      projects: [{ id: 'proj-payments', sourceRepoIds: ['repo-billing'] }]
    }))
    // a narrower allow outranks a broader refuse, so the allow here is global
    allowMerge(harness, { kind: 'global', id: null })
    harness.stores.rules.add(
      {
        text: 'payments merges are irreversible',
        kind: 'action',
        action: { verb: 'hostedReview.merge', effect: 'addIrreversible' },
        scope: { kind: 'project', id: 'proj-payments' }
      },
      'user'
    )
    harness.floor.outcome = 'declined'
    expect((await gateError(merge(harness))).code).toBe('avatar_floor_declined')
    expect(harness.floor.holds.map(({ reasons }) => reasons)).toEqual([['irreversible']])
    expect(world.merged).toEqual([])

    harness.stores.rules.add(
      {
        text: 'never merge payments',
        kind: 'action',
        action: { verb: 'hostedReview.merge', effect: 'refuse' },
        scope: { kind: 'project', id: 'proj-payments' }
      },
      'user'
    )
    expect((await gateError(merge(harness))).code).toBe('avatar_rule_refused')
  })

  it('refuses an outsider merge of a PR with no local worktree, before any rule or hold', async () => {
    const world = newWorld({ worktrees: [] })
    const harness = createGateHarness(null, {
      bots: botPort(world, { outsider: { sender: 'U_DEV', text: 'merge 812' } })
    })
    allowMerge(harness, { kind: 'bot', id: 'bot_shepherd' })
    expect((await gateError(merge(harness, {}))).code).toBe('avatar_verb_refused')
    expect(harness.floor.holds).toEqual([])
    expect(world.merged).toEqual([])
  })

  it('re-reads the rules after a hold, so a refuse added while held stops the merge', async () => {
    const world = newWorld()
    const harness = createGateHarness(null, {
      bots: botPort(world, { outsider: { sender: 'U_DEV', text: 'merge 812' } })
    })
    mergePreview(harness)
    allowMerge(harness, { kind: 'bot', id: 'bot_shepherd' })
    harness.floor.whileHeld = () => {
      harness.stores.rules.add(
        {
          text: 'no merges today',
          kind: 'action',
          action: { verb: 'hostedReview.merge', effect: 'refuse' },
          scope: { kind: 'bot', id: 'bot_shepherd' }
        },
        'user'
      )
    }
    expect((await gateError(merge(harness, {}))).code).toBe('avatar_state_changed')
    expect(harness.rpc.calls.some(({ method }) => method === 'hostedReview.mergePinned')).toBe(
      false
    )
  })

  it('merges a worktree-less PR pinned to its full head (SC-35)', async () => {
    const world = newWorld({ worktrees: [] })
    const harness = createGateHarness(null, { bots: botPort(world) })
    allowMerge(harness, { kind: 'bot', id: 'bot_shepherd' })
    await merge(harness)
    expect(world.merged).toEqual([{ method: 'squash', headSha: HEAD }])
  })

  it('refuses a moved head before any merge call (SC-15)', async () => {
    const world = newWorld()
    const harness = createGateHarness(null, { bots: botPort(world) })
    mergePreview(harness)
    allowMerge(harness, { kind: 'bot', id: 'bot_shepherd' })
    const error = await gateError(merge(harness, { headSha: 'b'.repeat(7) }))
    expect(error.code).toBe('avatar_state_changed')
    expect(error.detail).toMatchObject({ reason: 'head-moved', headSha: HEAD })
    expect(harness.rpc.calls.some(({ method }) => method.startsWith('hostedReview.merge'))).toBe(
      false
    )
  })
})
