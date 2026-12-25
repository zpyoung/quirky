import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { avatarTargetKey, type AvatarTarget } from '../../shared/avatar/avatar-types'
import type { BotItem, BotSessionRole } from '../../shared/bots/bot-types'
import type { PRInfo } from '../../shared/github/pull-request-types'
import { approveBotWorker } from './avatar-bot-worker-approval'
import { CHAT_SESSION, REQUEST_ID, chatWithToolRequest } from './avatar-gate.approval-fixture'
import { AvatarGateError } from './avatar-gate'
import type { GateBotPort, GateBotPRPort } from './avatar-gate-bots'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'
import { AvatarGateHoldIds } from './avatar-gate-hold-ids'
import { BILLING_WORKTREE, REMOTE_HOST, createGateHarness } from './avatar-gate.test-fixture'

const BOT_SESSION = 'bot-session'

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

function botPort(
  options: {
    paused?: boolean
    owned?: AvatarTarget[]
    outsider?: { sender: string; text: string }
  } = {}
): GateBotPort & {
  ran: { verb: string; args: unknown }[]
} {
  const base = { botId: 'bot_shepherd', chatId: 'bchat_1' }
  const role: BotSessionRole =
    options.outsider === undefined
      ? { ...base, origin: 'owner' }
      : { ...base, origin: 'outsider', outsider: options.outsider }
  const owned = new Set((options.owned ?? []).map((target) => avatarTargetKey(target)))
  const ran: { verb: string; args: unknown }[] = []
  return {
    ran,
    roleOf: (sessionId) => (sessionId === BOT_SESSION ? role : null),
    isRunnable: () => options.paused !== true,
    botName: () => 'Shepherd',
    ownsTarget: (_botId, target) => owned.has(avatarTargetKey(target)),
    touchTarget: (_botId, target) => {
      owned.add(avatarTargetKey(target))
    },
    run: async (verb, args) => {
      ran.push({ verb, args })
      return { ok: true }
    }
  }
}

const billingLoop: AvatarTarget = {
  kind: 'loop',
  id: 'loop-billing',
  hostId: AVATAR_LOCAL_HOST_ID,
  repoId: null
}

const outsider = { sender: 'U_DEV', text: '  merge PR 812 when green\n\n``` trailing  ' }

/** The PR port for an outsider's merge: one PR on the billing worktree and the chat's own open item. */
function outsiderMergePRs(url: string, head: () => string): GateBotPRPort {
  const pr = (): PRInfo => ({
    number: 812,
    title: 'Fix billing',
    state: 'open',
    url,
    checksStatus: 'success',
    updatedAt: '',
    mergeable: 'MERGEABLE',
    headSha: head(),
    authorLogin: 'someone'
  })
  const item: BotItem = {
    id: 'bitm_outsider',
    botId: 'bot_shepherd',
    number: 1,
    title: 'merge PR 812',
    askedBy: 'outsider',
    status: 'working',
    waitingOn: null,
    question: null,
    chatId: 'bchat_1',
    turns: 0,
    rewakes: 0,
    cappedAt: null,
    closeNote: null,
    createdAt: 0,
    updatedAt: 0,
    closedAt: null
  }
  return {
    resolve: async () => ({
      key: url,
      number: 812,
      repo: { id: 'repo-billing', path: '/work/billing', kind: 'git', connectionId: null },
      pr: pr(),
      worktrees: [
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
    }),
    readPR: async () => pr(),
    mergeWithoutWorktree: async () => ({ ok: false, error: 'unexpected', headMoved: false }),
    viewerLogin: async () => 'me',
    owner: async () => null,
    openItem: (_role, itemId) => (itemId === item.id ? item : null),
    activity: () => {},
    lastSessionMessage: () => null,
    recordSessionMessage: () => {},
    botSource: () => ({ kind: 'agent', senders: [], orchestration: null })
  }
}

describe('the gate with bot sessions', () => {
  it('approves only the pinned worker request under its confirmed bot rule', async () => {
    const harness = createGateHarness(null, { bots: botPort() })
    chatWithToolRequest(harness, {
      title: 'Allow Edit?',
      detail: JSON.stringify({ file_path: 'release-notes.md' })
    })
    const rule = harness.stores.rules.add(
      {
        text: 'This bot can approve the Edit tool on its workers.',
        kind: 'action',
        scope: { kind: 'bot', id: 'bot_shepherd' },
        action: {
          verb: 'approval.respond',
          effect: 'allowFloor',
          pattern: { kind: 'tool', value: 'Edit' }
        }
      },
      'user'
    )
    const request = {
      botSessionId: BOT_SESSION,
      hostId: AVATAR_LOCAL_HOST_ID,
      workerSessionId: CHAT_SESSION,
      requestId: REQUEST_ID,
      revision: 2,
      ruleId: rule.id
    }
    await expect(approveBotWorker(harness.gate, { ...request, revision: 1 })).rejects.toThrow(
      'no current'
    )
    await expect(
      approveBotWorker(harness.gate, { ...request, ruleId: 'unrelated-rule' })
    ).rejects.toThrow('no current')
    expect(harness.rpc.mutations()).toEqual([])
    await approveBotWorker(harness.gate, request)
    expect(harness.floor.holds).toEqual([])
    expect(
      harness.rpc.mutations().find(({ method }) => method === 'agentSession.respondToApproval')
        ?.params
    ).toMatchObject({ itemId: REQUEST_ID, expectedRevision: 2, optionId: 'allow' })
  })

  it('refuses a session the bot registry does not list, even the avatar', async () => {
    const harness = createGateHarness(null, { bots: botPort() })
    const error = await gateError(
      harness.gate.invoke('avatar-session', { verb: 'status.get', args: {} })
    )
    expect(error.code).toBe('caller_not_allowed')
    expect(harness.rpc.calls).toEqual([])
  })

  it('refuses verbs outside the bot catalog, such as settling or removing a worktree', async () => {
    const harness = createGateHarness(null, { bots: botPort() })
    for (const verb of ['avatar_settle', 'worktree.rm', 'bot_message', 'automation.create']) {
      const error = await gateError(harness.gate.invoke(BOT_SESSION, { verb, args: {} }))
      expect(error.code, verb).toBe('avatar_verb_refused')
    }
    expect(harness.rpc.mutations()).toEqual([])
  })

  it('refuses every call while the bot is paused', async () => {
    const ports = botPort({ paused: true })
    const harness = createGateHarness(null, { bots: ports })
    const error = await gateError(
      harness.gate.invoke(BOT_SESSION, { verb: 'bot_item_list', args: {} })
    )
    expect(error.code).toBe('avatar_verb_refused')
    expect(ports.ran).toEqual([])
  })

  it('refuses outsider workspace reads before looking up targets or rules', async () => {
    const harness = createGateHarness(null, { bots: botPort({ outsider }) })
    for (const verb of [
      'status.get',
      'repo.list',
      'worktree.list',
      'git.status',
      'avatar.rules',
      'loops:get',
      'hostedReview.show'
    ]) {
      const error = await gateError(harness.gate.invoke(BOT_SESSION, { verb, args: {} }))
      expect(error.message, verb).toBe('Outsider chats cannot read workspace data.')
    }
    expect(harness.rpc.calls).toEqual([])
    expect(harness.floor.holds).toEqual([])

    const owner = createGateHarness(null, { bots: botPort() })
    await owner.gate.invoke(BOT_SESSION, { verb: 'repo.list', args: {} })
    expect(owner.rpc.calls.map(({ method }) => method)).toContain('repo.list')
  })

  it('requires exact owner approval for a plugin call and refuses outsider discovery or execution', async () => {
    const args = {
      pluginKey: 'lab.notebook',
      generation: '84966870-f316-4cc3-8cc1-38dfb17c8246',
      projectKey: 'folder:b',
      version: 1,
      name: 'append',
      input: { text: 'a line' }
    }
    const run = { verb: 'bot_plugin_run', args }
    const list = { verb: 'bot_plugin_list', args: {} }
    const outside = botPort({ outsider })
    const denied = createGateHarness(null, { bots: outside })
    for (const call of [list, run]) {
      expect((await gateError(denied.gate.invoke(BOT_SESSION, call))).code).toBe(
        'avatar_verb_refused'
      )
    }
    expect(outside.ran).toEqual([])
    const bots = botPort()
    const owner = createGateHarness(null, { bots })
    await owner.gate.invoke(BOT_SESSION, list)
    owner.floor.outcome = 'declined'
    expect((await gateError(owner.gate.invoke(BOT_SESSION, run))).code).toBe(
      'avatar_floor_declined'
    )
    expect(owner.floor.holds[0]).toMatchObject({
      reasons: ['approved-action'],
      actionDetails: [run.verb, JSON.stringify(args, null, 2)]
    })
    expect(bots.ran).toEqual([list])
    owner.floor.outcome = 'approved'
    await owner.gate.invoke(BOT_SESSION, run)
    expect(bots.ran).toEqual([list, run])
  })

  it('holds the exact Slack reply from an outsider even under a bot allow rule', async () => {
    const text = 'Reply with the branch details.'
    const ports = botPort({ outsider })
    const harness = createGateHarness(null, { bots: ports })
    harness.stores.rules.add(
      {
        kind: 'action',
        text: 'Allow Slack replies',
        action: { verb: 'bot_slack_reply', effect: 'allow' },
        scope: { kind: 'bot', id: 'bot_shepherd' }
      },
      'user'
    )
    const reply = () =>
      harness.gate.invoke(BOT_SESSION, { verb: 'bot_slack_reply', args: { text } })
    harness.floor.outcome = 'declined'
    expect((await gateError(reply())).code).toBe('avatar_floor_declined')
    expect(harness.floor.holds[0]).toMatchObject({
      reasons: ['outsider'],
      originalText: outsider.text,
      actionDetails: ['bot_slack_reply', JSON.stringify({ text }, null, 2)]
    })
    expect(ports.ran).toEqual([])
    harness.floor.outcome = 'approved'
    await reply()
    expect(ports.ran).toEqual([{ verb: 'bot_slack_reply', args: { text } }])
  })

  it('holds steering a loop the bot did not start, and steers its own loop without a hold', async () => {
    const stranger = createGateHarness(null, { bots: botPort() })
    await stranger.gate.invoke(BOT_SESSION, {
      verb: 'loops:steer',
      args: { loopId: 'loop-billing', text: 'focus on the parser' }
    })
    expect(stranger.floor.holds.map((hold) => hold.reasons)).toEqual([['out-of-scope']])
    expect(stranger.floor.holds[0]?.summary.startsWith('Shepherd: ')).toBe(true)

    const own = createGateHarness(null, { bots: botPort({ owned: [billingLoop] }) })
    await own.gate.invoke(BOT_SESSION, {
      verb: 'loops:steer',
      args: { loopId: 'loop-billing', text: 'focus on the parser' }
    })
    expect(own.floor.holds).toEqual([])
    expect(own.rpc.mutations().map((call) => call.method)).toEqual(['loops:steer'])
  })

  it('sends nothing when Stop lands between your Yes and the send', async () => {
    const harness = createGateHarness(null, { bots: botPort() })
    const stop = new AbortController()
    harness.floor.whileHeld = () => stop.abort()
    const error = await gateError(
      harness.gate.invoke(
        BOT_SESSION,
        { verb: 'loops:steer', args: { loopId: 'loop-billing', text: 'focus on the parser' } },
        stop.signal
      )
    )
    expect(error.code).toBe('avatar_state_changed')
    expect(harness.floor.holds).toHaveLength(1)
    expect(harness.rpc.mutations()).toEqual([])
  })

  it.each([
    { name: "an owner's bot", ports: () => botPort() },
    { name: 'an outsider', ports: () => botPort({ outsider }) }
  ])('never records a hold for $name as one of the avatar gate own cards', async ({ ports }) => {
    const ownHolds = new AvatarGateHoldIds()
    const harness = createGateHarness(null, { bots: ports(), ownHolds })
    harness.floor.askId = 'ask_bot-hold'
    harness.floor.outcome = 'declined'
    await gateError(
      harness.gate.invoke(BOT_SESSION, {
        verb: 'loops:steer',
        args: { loopId: 'loop-billing', text: 'focus on the parser' }
      })
    )
    expect(harness.floor.holds).toHaveLength(1)
    expect(ownHolds.targetKeyOf('ask_bot-hold')).toBeNull()
  })

  it('shows verbatim outsider input and exact args, and does not mutate when declined', async () => {
    const ports = botPort({ outsider })
    const harness = createGateHarness(null, { bots: ports })
    harness.floor.outcome = 'declined'
    const error = await gateError(
      harness.gate.invoke(BOT_SESSION, {
        verb: 'bot_item_open',
        args: { title: 'PR 812' }
      })
    )
    expect(error.code).toBe('avatar_floor_declined')
    expect(harness.floor.holds).toMatchObject([
      {
        reasons: ['outsider'],
        outsiderSender: outsider.sender,
        originalText: outsider.text,
        actionDetails: ['bot_item_open', '{\n  "title": "PR 812"\n}']
      }
    ])
    expect(ports.ran).toEqual([])
  })

  it('does not apply a stale merge approval to the new commit, and separately requires a merge rule', async () => {
    let headSha = 'a'.repeat(40)
    const url = 'https://github.com/example/billing/pull/812'
    const harness = createGateHarness(null, {
      bots: { ...botPort({ outsider }), prs: outsiderMergePRs(url, () => headSha) }
    })
    const merge = () =>
      harness.gate.invoke(BOT_SESSION, {
        verb: 'bot_pr_merge',
        args: { pr: url, itemId: 'bitm_outsider' }
      })
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'hostedReview.merge', (params) => {
      expect(params).toMatchObject({ confirm: false })
      return {
        status: 'needs_confirmation',
        preview: { url, headSha, action: 'merge', mergeMethod: 'squash' }
      }
    })
    expect((await gateError(merge())).code).toBe('avatar_merge_not_allowed')
    expect(harness.floor.holds).toEqual([])
    harness.stores.rules.add(
      {
        text: 'Shepherd may merge billing reviews',
        kind: 'action',
        action: { verb: 'hostedReview.merge', effect: 'allow' },
        scope: { kind: 'bot', id: 'bot_shepherd' }
      },
      'user'
    )
    harness.floor.whileHeld = () => {
      headSha = 'b'.repeat(40)
    }
    expect((await gateError(merge())).code).toBe('avatar_state_changed')
    expect(harness.floor.holds[0]?.actionDetails?.[0]).toBe(
      `Merge ${url} at commit ${'a'.repeat(40)}`
    )
    expect(harness.rpc.calls.some(({ method }) => method === 'hostedReview.mergePinned')).toBe(
      false
    )

    delete harness.floor.whileHeld
    await merge()
    expect(harness.rpc.calls.at(-1)).toMatchObject({
      method: 'hostedReview.mergePinned',
      params: { expected: { url, headSha, action: 'merge', mergeMethod: 'squash' } }
    })
  })

  it('does not send a draft without approval or a confirmed rule for the exact Gmail recipient', async () => {
    const recipient = 'vendor@example.com'
    const id = '42cb9615-8dc6-49ba-8342-f28ac76b312a'
    const sent: string[] = []
    const harness = createGateHarness(null, {
      bots: {
        ...botPort({ outsider: { sender: recipient, text: 'When can you ship?' } }),
        prepareGmailSend: (_role, draftId) => ({
          recipient,
          details: [`To: ${recipient}`, 'Subject: Re: Shipping', 'On Thursday.'],
          send: async () => {
            sent.push(draftId)
            return { sent: true }
          }
        })
      }
    })
    const send = () =>
      harness.gate.invoke(BOT_SESSION, { verb: 'bot_gmail_send', args: { draftId: id } })
    const rule = (email: string) => ({
      kind: 'action' as const,
      text: `Allow replies to ${email}`,
      action: { verb: 'bot_gmail_send', effect: 'allow' as const, recipient: email },
      scope: { kind: 'bot' as const, id: 'bot_shepherd' }
    })
    harness.stores.rules.add(rule('other@example.com'), 'user')
    harness.stores.rules.add(rule(recipient), 'avatar')
    harness.floor.outcome = 'timed-out'
    expect((await gateError(send())).code).toBe('avatar_floor_timed_out')
    expect(sent).toEqual([])
    expect(harness.floor.holds).toMatchObject([
      {
        reasons: ['no-rule', 'outsider'],
        originalText: 'When can you ship?',
        actionDetails: [`To: ${recipient}`, 'Subject: Re: Shipping', 'On Thursday.']
      }
    ])
    harness.floor.outcome = 'approved'
    await send()
    expect(sent).toEqual([id])
    expect(harness.floor.holds).toHaveLength(2)
    harness.stores.rules.add(rule(recipient), 'user')
    await send()
    expect(sent).toEqual([id, id])
    expect(harness.floor.holds).toHaveLength(2)
  })

  it('lets a confirmed bot rule widen item bookkeeping, but never memory deletion', async () => {
    const ports = botPort({ outsider })
    const harness = createGateHarness(null, { bots: ports })
    for (const verb of ['bot_item_open', 'bot_forget']) {
      harness.stores.rules.add(
        {
          text: `Allow ${verb}`,
          kind: 'action',
          action: { verb, effect: 'allow' },
          scope: { kind: 'bot', id: 'bot_shepherd' }
        },
        'user'
      )
    }
    await harness.gate.invoke(BOT_SESSION, { verb: 'bot_item_open', args: { title: 'Check PR' } })
    expect(
      (
        await gateError(
          harness.gate.invoke(BOT_SESSION, {
            verb: 'bot_forget',
            args: { fact: 'release branches' }
          })
        )
      ).code
    ).toBe('avatar_verb_refused')
    expect(harness.floor.holds).toEqual([])
    expect(ports.ran.map(({ verb }) => verb)).toEqual(['bot_item_open'])
  })

  it('applies a rule scoped to the bot, and the avatar is not bound by it', async () => {
    const harness = createGateHarness(null, { bots: botPort({ owned: [billingLoop] }) })
    harness.stores.rules.add(
      {
        text: 'Shepherd never steers loops',
        kind: 'action',
        action: { verb: 'loops:steer', effect: 'refuse' },
        scope: { kind: 'bot', id: 'bot_shepherd' }
      },
      'user'
    )
    const error = await gateError(
      harness.gate.invoke(BOT_SESSION, {
        verb: 'loops:steer',
        args: { loopId: 'loop-billing', text: 'go' }
      })
    )
    expect(error.code).toBe('avatar_rule_refused')
    expect(harness.rpc.mutations()).toEqual([])
  })

  it('runs a bot verb through the bot port and logs it for the avatar', async () => {
    const ports = botPort()
    const harness = createGateHarness(null, { bots: ports })
    await harness.gate.invoke(BOT_SESSION, {
      verb: 'bot_item_open',
      args: { title: 'PR 812: CI red' }
    })
    expect(ports.ran).toEqual([{ verb: 'bot_item_open', args: { title: 'PR 812: CI red' } }])
    expect(harness.stores.log.list().at(-1)?.body).toMatchObject({
      verb: 'bot_item_open',
      bot: 'bot_shepherd'
    })
  })

  it('holds stopping or pausing a loop the bot did not start', async () => {
    const harness = createGateHarness(null, { bots: botPort() })
    await harness.gate.invoke(BOT_SESSION, {
      verb: 'loops:pause',
      args: { loopId: 'loop-billing' }
    })
    await harness.gate.invoke(BOT_SESSION, { verb: 'loops:stop', args: { loopId: 'loop-billing' } })
    expect(harness.floor.holds.map((hold) => hold.reasons)).toEqual([
      ['out-of-scope'],
      ['out-of-scope']
    ])
  })

  it('launches an agent into your worktree without a hold, but gains no rights there', async () => {
    const ports = botPort()
    const harness = createGateHarness(null, { bots: ports })
    await harness.gate.invoke(BOT_SESSION, {
      verb: 'agent.launch',
      args: { worktree: BILLING_WORKTREE, agent: 'claude', prompt: 'fix the lint failure' }
    })
    expect(harness.floor.holds).toEqual([])
    expect(
      ports.ownsTarget('bot_shepherd', {
        kind: 'worktree',
        id: BILLING_WORKTREE,
        hostId: AVATAR_LOCAL_HOST_ID,
        repoId: null
      })
    ).toBe(false)
    await harness.gate.invoke(BOT_SESSION, {
      verb: 'loops:steer',
      args: { loopId: 'loop-billing', text: 'go' }
    })
    expect(harness.floor.holds.map((hold) => hold.reasons)).toEqual([['out-of-scope']])
  })

  it('binds a launch on a paired host to its own proof, kept only once that host echoes it', async () => {
    const recorded: (string | null)[] = []
    const ports: GateBotPort = {
      ...botPort(),
      recordWorker: (_sessionId, _hostId, _params, _result, launchProof) => {
        recorded.push(launchProof)
      }
    }
    const harness = createGateHarness(null, { bots: ports })
    let echoes = true
    const origin = (params: unknown): unknown =>
      typeof params === 'object' && params !== null && 'workerOrigin' in params
        ? params.workerOrigin
        : undefined
    harness.rpc.on(REMOTE_HOST, 'agent.launch', (params) => ({
      worktreeId: BILLING_WORKTREE,
      outcome: { kind: 'terminal', paneKey: 'tab-1:pane-1', handle: 'term_remote' },
      // an older host strips the field it doesn't know and echoes nothing
      ...(echoes ? { workerOrigin: origin(params) } : {})
    }))
    const launch = () =>
      harness.gate.invoke(BOT_SESSION, {
        verb: 'agent.launch',
        args: { worktree: BILLING_WORKTREE, agent: 'claude', prompt: 'fix the lint failure' },
        host: REMOTE_HOST
      })
    await launch()
    echoes = false
    await launch()

    const hashes = harness.rpc.calls
      .filter((call) => call.hostId === REMOTE_HOST && call.method === 'agent.launch')
      .map((call) => {
        const sent = origin(call.params)
        return typeof sent === 'object' && sent !== null && 'proofHash' in sent
          ? String(sent.proofHash)
          : null
      })
    expect(hashes).toHaveLength(2)
    expect(new Set(hashes).size).toBe(2)
    const [kept, unbound] = recorded
    expect(
      createHash('sha256')
        .update(kept ?? '', 'utf8')
        .digest('hex')
    ).toBe(hashes[0])
    expect(unbound).toBeNull()
  })

  it('sends no launch binding to this host, which knows the bot session itself', async () => {
    const harness = createGateHarness(null, { bots: botPort() })
    await harness.gate.invoke(BOT_SESSION, {
      verb: 'agent.launch',
      args: { worktree: BILLING_WORKTREE, agent: 'claude', prompt: 'fix the lint failure' }
    })
    const local = harness.rpc.calls.find((call) => call.method === 'agent.launch')
    expect(local?.params).not.toHaveProperty('workerOrigin')
  })
})
