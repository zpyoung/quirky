import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { agentJournalSubmissionKey } from '../../shared/agent-session-journal-item-key'
import type { NeedsYouResolution } from '../../shared/needs-you/needs-you-types'
import type { AvatarTurnContext } from './avatar-gate-contract'
import { AvatarGateHoldIds } from './avatar-gate-hold-ids'
import {
  createGateHarness,
  BILLING_WORKTREE,
  FOLDER_WORKTREE,
  inboxItem,
  inboxTurn,
  REMOTE_HOST,
  SESSION_ID
} from './avatar-gate.test-fixture'
import {
  rootSubmission,
  running,
  runningTurn,
  userRow,
  type AvatarRig
} from './avatar-runtime.test-fixture'
import type { AvatarFloorOutcome } from './avatar-floor-hold'
import { AVATAR_HELD_CALL_METHOD, AVATAR_HELD_CALL_RESULT } from './avatar-held-call-reply'
import { AVATAR_LOCAL_HOST_ID, AvatarRpcCallError } from './avatar-rpc-port'
import { setupIssueAction } from './avatar-issue-create.test.fixture'
import {
  avatarTerminalReportKey,
  endAvatarChatReportWait,
  pendingAvatarChatReport
} from './avatar-chat-follow-up'

// ids, paths, prompts and card text are copied from the round-24 evidence
const SHOPSCOUT_REPO = '4d49ca4f-daa7-4c0b-bf17-453fa6bc7f6d'
const RUNEWRIGHT_REPO = 'e30a1185-d479-4565-bd12-82c1ef8edb7d'
const PANDO_REPO = '063effe4-25f2-4b0c-b3a5-4eeebccb867a'
const WORKSPACES = '/Users/zpyoung/.workday-copy/home/quirky/workspaces'
const SHOPSCOUT = `${SHOPSCOUT_REPO}::${WORKSPACES}/workday-shopscout/wrk6-27-never-show-again`
const WRK37 = `${RUNEWRIGHT_REPO}::${WORKSPACES}/workday-runewright/wrk-37-pause-when-i-leave`
const PANDO = `${PANDO_REPO}::/Users/zpyoung/.workday-copy/projects/workday-pando`
const SHOPSCOUT_TERMINAL = 'term_b6d3b0ae-8b8d-4218-82b5-1d86178c7249'
const PANDO_TERMINAL = 'term_342c2a11-76e5-4c4d-a8cb-d28d993debcb'
const BATCH_ID = 'abat_01MAK7QDHME4480Y7N1MHGVA4J'
const ITEM_ID = 'itm_01MAK7PQ016VAR589ZGMS6VPAK'
const SHOPSCOUT_ASK = 'ask_873b5d96-8cb1-4c8e-baf7-eff7e55e90ec'
const WRK37_ASK = 'ask_515ca753-068f-4db5-8e37-83c4f66999e7'
const PROMPT = `From the user's avatar, on this computer. Review https://github.com/zpyoung/workday-shopscout/pull/66 (WRK6-27, already filed in project:github:zpyoung/workday-shopscout; link your work there). The user's words: "some offers keep coming back that I never want to see again. Give me a 'Never show this again' on an offer, and a way to undo it." Check that a hidden offer really stays gone when it turns up again, that undo works right away and later from the Hidden offers list, and look at what happens to a price watch on a hidden offer (the builder says it is kept and keeps using checks until deleted). Fix what you find and push to the PR. Merge when you're satisfied and the 'mac / ...' statuses are green on the final head; don't loosen GitHub rules or force it. Facebook Marketplace stays off and nobody runs a live Facebook search. Don't update the user's running ShopScout. Finish your turn with the result, how to try it, and anything about watches or paid checks the user should know.`
const WRK37_PROMPT = `From the user's avatar, on this computer. Review https://github.com/zpyoung/workday-runewright/pull/51 (WRK-37, already filed in project:github:zpyoung/workday-runewright; link your work there). What the user asked: "If I click away from the game or switch tabs in the middle of a wave, the wave should wait for me and say it's paused. I press a key or click to go on." Check it really does that, fix what you find and push to the PR. DO NOT MERGE: the user wants to look first. Another PR for WRK-38 (? shows all keys) may also touch App.tsx. On this Mac run only the feature's own tests, never the whole browser suite. Finish your turn with what you found, the PR link and how to try it.`
const PANDO_MESSAGE = `From the user's avatar. I can't see the whole Ready list on your screen. Send me just the ready worktrees as your finish report (the same quirky chat ping way, using the report token in your original instructions), compact: folder names only, comma-separated, for those under /Users/zpyoung/.workday-copy/home/quirky/workspaces/workday-pando/, and full absolute paths for any that are elsewhere. Include list-uncommitted-only if it has nothing built and no active agent. State the count. Still read only: remove nothing.`
const WRK37_CARD = `The avatar wants to: Start an agent in an existing workspace, as a chat or a terminal. Use agent.available for registered chat agent IDs; plugin agents default to chat. on workday-runewright / wrk-37-pause-when-i-leave\n\nIt acts on something outside what this turn is about, after reading an agent's output.\nIt starts work you didn't ask for, from a prompt the avatar wrote.\n\nPrompt it would give the agent, verbatim:\n${WRK37_PROMPT}`
const TURN19_BATCH = 'abat_01MAK7PJ2CS97DE1MX8J6TF5WF'
const TURN19_ITEM = 'itm_01MAK7JWW96G27G4CMMM8XZ0FC'
const LIST_UNCOMMITTED_TERMINAL = 'term_da03502b-64e5-4d4e-9e97-f6a51d5e54d6'
const LIST_UNCOMMITTED = `${PANDO_REPO}::${WORKSPACES}/workday-pando/list-uncommitted-only`
const CARD = `The avatar wants to: Start an agent in an existing workspace, as a chat or a terminal. Use agent.available for registered chat agent IDs; plugin agents default to chat. on workday-shopscout / wrk6-27-never-show-again\n\nIt acts on something outside what this turn is about.\nIt starts work you didn't ask for, from a prompt the avatar wrote.\n\nPrompt it would give the agent, verbatim:\n${PROMPT}`

const harnesses: ReturnType<typeof createGateHarness>[] = []
const rigs: AvatarRig[] = []

afterEach(() => {
  for (const handle of [SHOPSCOUT_TERMINAL, PANDO_TERMINAL]) {
    const wait = pendingAvatarChatReport(avatarTerminalReportKey(handle))
    if (wait !== null) {
      endAvatarChatReportWait(wait)
    }
  }
  for (const harness of harnesses.splice(0)) {
    harness.stores.database.close()
  }
  for (const rig of rigs.splice(0)) {
    rig.stores.database.close()
  }
})

function world(turn: AvatarTurnContext, ownHolds?: AvatarGateHoldIds) {
  const harness = createGateHarness(turn, ownHolds === undefined ? {} : { ownHolds })
  harnesses.push(harness)
  const worktrees = [
    { id: SHOPSCOUT, repoId: SHOPSCOUT_REPO },
    { id: WRK37, repoId: RUNEWRIGHT_REPO },
    { id: PANDO, repoId: PANDO_REPO },
    { id: FOLDER_WORKTREE, repoId: 'folder-notes' },
    { id: BILLING_WORKTREE, repoId: 'repo-billing' }
  ]
  for (const host of [AVATAR_LOCAL_HOST_ID, REMOTE_HOST]) {
    harness.rpc.on(host, 'worktree.list', () => ({ worktrees }))
    harness.rpc.on(host, 'worktree.show', (params) => {
      const { worktree: id } = z.object({ worktree: z.string() }).parse(params)
      const worktree = worktrees.find((row) => row.id === id)
      if (worktree === undefined) {
        throw new AvatarRpcCallError('selector_not_found', `No worktree ${id}`)
      }
      return { worktree }
    })
  }
  harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'terminal.list', () => ({
    terminals: [
      { handle: SHOPSCOUT_TERMINAL, worktreeId: SHOPSCOUT },
      { handle: PANDO_TERMINAL, worktreeId: PANDO }
    ]
  }))
  harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'loops:get', () => ({
    id: 'shopscout-loop',
    worktreeId: SHOPSCOUT
  }))
  harness.floor.outcome = 'declined'
  return harness
}

/** The avatar's own gate puts up the launch card for this worktree under this ask id. */
async function raiseOwnCard(
  holds: AvatarGateHoldIds,
  worktree: string,
  askId: string
): Promise<void> {
  const harness = world(inboxTurn([]), holds)
  harness.floor.askId = askId
  await expect(
    harness.gate.invoke(SESSION_ID, {
      verb: 'agent.launch',
      args: { worktree, agent: 'codex', prompt: worktree === WRK37 ? WRK37_PROMPT : PROMPT }
    })
  ).rejects.toMatchObject({ code: 'avatar_floor_declined' })
  expect(harness.floor.holds[0]?.reasons).toContain('inbox-starts-work')
}

type WakeOptions = {
  holds?: AvatarGateHoldIds
  /** The worktree the Needs you row names. */
  worktree?: string
  askId?: string
  optionId?: string
  record?: boolean
  resolution?: NeedsYouResolution
  hostId?: string
}

async function approvalWake(options: WakeOptions = {}): Promise<AvatarTurnContext> {
  const holds = options.holds ?? new AvatarGateHoldIds()
  const rig = await running({ ownHolds: holds })
  rigs.push(rig)
  const worktree = options.worktree ?? SHOPSCOUT
  const askId = options.askId ?? SHOPSCOUT_ASK
  const card = worktree === WRK37 ? WRK37_CARD : CARD
  if (options.record !== false) {
    rig.stores.inbox.save(
      inboxItem({
        id: ITEM_ID,
        kind: 'approval',
        hostId: options.hostId ?? AVATAR_LOCAL_HOST_ID,
        holdKey: `approval:local:${askId}`,
        source: { kind: 'ask', id: askId, worktreeId: worktree },
        originalText: card,
        state: 'resolved',
        resolution: options.resolution ?? { by: 'you', reason: 'answered', at: 1798089455154 }
      })
    )
  }
  rig.runtime.wake({
    batchId: BATCH_ID,
    items: [],
    userActions: [
      {
        seq: 1,
        id: 'answer-shopscout',
        at: 1798089455154,
        kind: 'user-acted',
        target: null,
        body: {
          itemId: ITEM_ID,
          kind: 'approval',
          actions: ['ask.answer'],
          answer: { optionId: options.optionId ?? 'approve' },
          method: 'avatar.answer',
          originalText: card,
          source: { kind: 'ask', id: askId, worktreeId: worktree },
          hostId: 'local',
          state: 'resolved',
          answerLabel: 'Approved'
        }
      }
    ],
    openedAt: 1798089455154
  })
  await vi.waitFor(() => expect(rig.host.sent).toHaveLength(1))
  const wake = rig.host.sent[0]!
  rig.host.journal.items = [
    runningTurn('turn-20', agentJournalSubmissionKey(wake.clientMessageId), 1)
  ]
  rig.host.working('avatar-1')
  await vi.waitFor(() => expect(rig.runtime.currentTurn()?.turnId).toBe('turn-20'))
  const turn = rig.runtime.currentTurn()
  if (turn === null) {
    throw new Error('Approval wake did not open a turn')
  }
  expect(turn.batchTargetKeys).toEqual([])
  return turn
}

/** You approve the ShopScout reviewer card the avatar's own gate put up. */
async function ownApprovalWake(options: WakeOptions = {}): Promise<AvatarTurnContext> {
  const holds = new AvatarGateHoldIds()
  await raiseOwnCard(holds, SHOPSCOUT, SHOPSCOUT_ASK)
  return approvalWake({ ...options, holds })
}

function allow(harness: ReturnType<typeof createGateHarness>, verb: string): void {
  harness.stores.rules.add(
    {
      text: `Don't ask before ${verb === 'agent.launch' ? 'starting' : 'messaging'} agents: when the user asks for work, that is a yes.`,
      kind: 'action',
      action: { verb, effect: 'allow' },
      scope: { kind: 'global', id: null }
    },
    'user'
  )
}

const launch = {
  verb: 'agent.launch',
  args: { worktree: SHOPSCOUT, agent: 'codex', prompt: PROMPT }
}
const steer = { verb: 'loops:steer', args: { loopId: 'shopscout-loop', text: PROMPT } }

describe('standing rules in the turn your approval of an avatar card wakes', () => {
  it('retries the ShopScout reviewer under the existing launch rule after runtime_error', async () => {
    const harness = world(await ownApprovalWake())
    allow(harness, 'agent.launch')
    let starts = 0
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'agent.launch', () => {
      starts += 1
      if (starts === 1) {
        throw new AvatarRpcCallError('runtime_error', 'Terminal limit reached')
      }
      return { sessionId: 'reviewer' }
    })

    await expect(harness.gate.invoke(SESSION_ID, launch)).rejects.toMatchObject({
      code: 'runtime_error'
    })
    await harness.gate.invoke(SESSION_ID, launch)

    expect(starts).toBe(2)
    expect(harness.floor.holds).toEqual([])
  })

  it('allows a different next step in that repository under its matching standing rule', async () => {
    const harness = world(await ownApprovalWake())
    allow(harness, 'loops:steer')
    await harness.gate.invoke(SESSION_ID, steer)
    expect(harness.floor.holds).toEqual([])
    expect(harness.rpc.calls.some((entry) => entry.method === 'loops:steer')).toBe(true)
  })

  it.each([launch, steer])('still asks for $verb without its own standing rule', async (call) => {
    const harness = world(await ownApprovalWake())
    if (call.verb !== 'agent.launch') {
      allow(harness, 'agent.launch')
    }
    await expect(harness.gate.invoke(SESSION_ID, call)).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(harness.floor.holds[0]?.reasons).toContain('out-of-scope')
    expect(harness.rpc.calls.some((entry) => entry.method === call.verb)).toBe(false)
  })

  it('messages an agent in the approved repository under the messaging rule', async () => {
    const harness = world(await ownApprovalWake())
    allow(harness, 'agent.message')
    await harness.gate.invoke(SESSION_ID, {
      verb: 'agent.message',
      args: { target: { kind: 'terminal', handle: SHOPSCOUT_TERMINAL }, text: PROMPT }
    })
    expect(harness.floor.holds).toEqual([])
    expect(harness.agent.terminalWrites).toEqual([SHOPSCOUT_TERMINAL])
  })

  it('still asks to message the approved repository without a messaging rule', async () => {
    const harness = world(await ownApprovalWake())
    await expect(
      harness.gate.invoke(SESSION_ID, {
        verb: 'agent.message',
        args: { target: { kind: 'terminal', handle: SHOPSCOUT_TERMINAL }, text: PROMPT }
      })
    ).rejects.toMatchObject({ code: 'avatar_floor_declined' })
    expect(harness.floor.holds[0]?.reasons).toEqual(['out-of-scope'])
    expect(harness.agent.terminalWrites).toEqual([])
  })

  it('still asks for the actual Pando message after approving the Runewright reviewer', async () => {
    const holds = new AvatarGateHoldIds()
    await raiseOwnCard(holds, WRK37, WRK37_ASK)
    const harness = world(await approvalWake({ holds, worktree: WRK37, askId: WRK37_ASK }))
    allow(harness, 'agent.message')
    await expect(
      harness.gate.invoke(SESSION_ID, {
        verb: 'agent.message',
        args: { target: { kind: 'terminal', handle: PANDO_TERMINAL }, text: PANDO_MESSAGE }
      })
    ).rejects.toMatchObject({ code: 'avatar_floor_declined' })
    expect(harness.floor.holds[0]?.reasons).toEqual(['out-of-scope'])
    expect(harness.agent.terminalWrites).toEqual([])
  })

  it('counts for the approved repository only, not the others in its project', async () => {
    const harness = world(await ownApprovalWake())
    allow(harness, 'loops:steer')
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'project.list', () => ({
      projects: [{ id: 'host-owned-project', sourceRepoIds: [SHOPSCOUT_REPO, PANDO_REPO] }]
    }))
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'worktree.show', (params) => {
      const { worktree: id } = z.object({ worktree: z.string() }).parse(params)
      return {
        worktree: {
          id,
          repoId: id === SHOPSCOUT ? SHOPSCOUT_REPO : PANDO_REPO,
          projectId: 'host-owned-project'
        }
      }
    })
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'loops:get', () => ({
      id: 'shopscout-loop',
      worktreeId: PANDO
    }))
    await expect(harness.gate.invoke(SESSION_ID, steer)).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(harness.floor.holds[0]?.reasons).toContain('out-of-scope')
  })

  it('works for an approved card on a folder workspace', async () => {
    const holds = new AvatarGateHoldIds()
    await raiseOwnCard(holds, FOLDER_WORKTREE, SHOPSCOUT_ASK)
    const harness = world(await approvalWake({ holds, worktree: FOLDER_WORKTREE }))
    allow(harness, 'loops:steer')
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'loops:get', () => ({
      id: 'shopscout-loop',
      worktreeId: FOLDER_WORKTREE
    }))
    await harness.gate.invoke(SESSION_ID, steer)
    expect(harness.floor.holds).toEqual([])
  })

  it('leaves a merge to its own rules, whatever you approved', async () => {
    const harness = world(await ownApprovalWake())
    allow(harness, 'hostedReview.merge')
    await expect(
      harness.gate.invoke(SESSION_ID, {
        verb: 'hostedReview.merge',
        args: { worktree: SHOPSCOUT, method: 'squash' }
      })
    ).rejects.toMatchObject({ code: 'avatar_floor_declined' })
    expect(harness.floor.holds[0]?.reasons).toContain('out-of-scope')
    expect(harness.rpc.calls.some((entry) => entry.method === 'hostedReview.merge')).toBe(false)
  })

  it('takes the repository from the card the gate raised, never from the row', async () => {
    const holds = new AvatarGateHoldIds()
    await raiseOwnCard(holds, WRK37, WRK37_ASK)
    const harness = world(await approvalWake({ holds, worktree: SHOPSCOUT, askId: WRK37_ASK }))
    allow(harness, 'agent.launch')
    await expect(harness.gate.invoke(SESSION_ID, launch)).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(harness.floor.holds[0]?.reasons).toEqual(['out-of-scope', 'inbox-starts-work'])
  })

  it.each<{ name: string; options: WakeOptions }>([
    { name: 'a forged avatar card an agent made', options: { askId: 'ask_forged-by-agent' } },
    {
      name: "an agent's gated CLI call",
      options: { askId: 'ask_6f0c1e2a-agent-cli-approval' }
    },
    { name: 'a denied card', options: { optionId: 'reject' } },
    {
      name: 'an expired card',
      options: { resolution: { by: 'source', reason: 'timed-out', at: 1798089455154 } }
    },
    {
      name: 'a superseded card',
      options: { resolution: { by: 'source', reason: 'withdrawn', at: 1798089455154 } }
    },
    {
      name: 'a card the avatar answered',
      options: { resolution: { by: 'avatar', reason: 'answered', at: 1798089455154 } }
    },
    { name: 'a missing row', options: { record: false } },
    { name: 'a row from another host', options: { hostId: REMOTE_HOST } }
  ])('gives no ShopScout authority from $name', async ({ options }) => {
    const holds = new AvatarGateHoldIds()
    await raiseOwnCard(holds, SHOPSCOUT, SHOPSCOUT_ASK)
    const harness = world(await approvalWake({ ...options, holds }))
    allow(harness, 'agent.launch')
    await expect(harness.gate.invoke(SESSION_ID, launch)).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(harness.floor.holds[0]?.reasons).toEqual(['out-of-scope', 'inbox-starts-work'])
  })

  it('never carries approval authority across hosts or into a later wake', async () => {
    const harness = world(await ownApprovalWake())
    allow(harness, 'agent.launch')
    await expect(
      harness.gate.invoke(SESSION_ID, { ...launch, host: REMOTE_HOST })
    ).rejects.toMatchObject({ code: 'avatar_floor_declined' })
    harness.session.turn = inboxTurn([])
    await expect(harness.gate.invoke(SESSION_ID, launch)).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(harness.floor.holds).toHaveLength(2)
  })

  it('keeps plugin writes behind their own approval rules', async () => {
    const { harness, call, saved } = setupIssueAction()
    const holds = new AvatarGateHoldIds()
    await raiseOwnCard(holds, BILLING_WORKTREE, SHOPSCOUT_ASK)
    harness.session.turn = await approvalWake({ holds, worktree: BILLING_WORKTREE })
    allow(harness, 'plugins.runAction')
    harness.floor.outcome = 'declined'
    await expect(harness.gate.invoke(SESSION_ID, call)).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(harness.floor.holds[0]?.reasons).toContain('out-of-scope')
    expect(saved).toEqual([])
  })
})

function approvalRow(askId: string): ReturnType<typeof inboxItem> {
  return inboxItem({
    id: ITEM_ID,
    kind: 'approval',
    holdKey: `approval:local:${askId}`,
    source: { kind: 'ask', id: askId, worktreeId: SHOPSCOUT },
    originalText: CARD,
    state: 'resolved',
    resolution: { by: 'you', reason: 'answered', at: 1798089455154 }
  })
}

/** Turn 19 of round 24: the Pando terminal's finish report, woken while nothing else ran. */
async function inboxTurn19(rig: AvatarRig): Promise<void> {
  const finished = inboxItem({
    id: TURN19_ITEM,
    kind: 'finished',
    holdKey: `finished:local:${LIST_UNCOMMITTED_TERMINAL}`,
    source: { kind: 'terminal', id: LIST_UNCOMMITTED_TERMINAL, worktreeId: LIST_UNCOMMITTED },
    originalText: `Terminal ${LIST_UNCOMMITTED_TERMINAL} finished a turn. Read its report and follow up on any work waiting for it.`
  })
  rig.stores.inbox.save(finished)
  rig.runtime.wake({ batchId: TURN19_BATCH, items: [finished], userActions: [], openedAt: 1 })
  await vi.waitFor(() => expect(rig.host.sent).toHaveLength(1))
  rig.host.journal.working = true
  rig.host.journal.items = [
    runningTurn('turn-19', agentJournalSubmissionKey(rig.host.sent[0]!.clientMessageId), 1)
  ]
  rig.host.working('avatar-1')
  await vi.waitFor(() => expect(rig.runtime.currentTurn()?.turnId).toBe('turn-19'))
}

/** A Turn 19 you typed, after a rule change you made, so the host steers the rules in first. */
async function userTurn19WithRulesSteer(rig: AvatarRig): Promise<void> {
  rig.host.journal.items = [runningTurn('turn-seed', 'seed-row', 1)]
  rig.host.working('avatar-1')
  await vi.waitFor(() => expect(rig.runtime.currentTurn()?.turnId).toBe('turn-seed'))
  rig.host.completeTurn('avatar-1', 'turn-seed')
  rig.stores.rules.add(
    {
      text: 'Leave the merging to me.',
      kind: 'judgment',
      action: null,
      scope: { kind: 'global', id: null }
    },
    'user'
  )
  rig.host.journal.working = true
  rig.host.journal.items = [
    runningTurn('turn-19', 'user-row', 3),
    userRow('user-row', 4, 'Have a Codex review the ShopScout PR.')
  ]
  rig.host.journal.submissions = [rootSubmission('user-row')]
  rig.host.working('avatar-1')
  await vi.waitFor(() => expect(rig.host.sent).toHaveLength(1))
  expect(rig.host.sent[0]?.text).toContain('Quirky: your rules changed.')
}

/**
 * You press Approve on the gate's own ShopScout card while Turn 19 is still running, so the answer
 * is steered in; the host then starts Turn 20 from the send named by `opener`.
 */
async function steeredApproval(
  options: { askId?: string; optionId?: string; opener?: 'approval' | 'rules' } = {}
): Promise<AvatarTurnContext> {
  const holds = new AvatarGateHoldIds()
  await raiseOwnCard(holds, SHOPSCOUT, SHOPSCOUT_ASK)
  const rig = await running({ ownHolds: holds })
  rigs.push(rig)
  await (options.opener === 'rules' ? userTurn19WithRulesSteer(rig) : inboxTurn19(rig))
  const before = rig.host.sent.length
  rig.stores.inbox.save(approvalRow(options.askId ?? SHOPSCOUT_ASK))
  rig.stores.log.append({
    kind: 'user-acted',
    target: null,
    body: {
      method: 'needsYou.answer',
      itemId: ITEM_ID,
      answer: { optionId: options.optionId ?? 'approve' }
    }
  })
  await vi.waitFor(() => expect(rig.host.sent).toHaveLength(before + 1))
  const steered = rig.host.sent[before]!
  expect(steered.text).toContain(`"itemId":"${ITEM_ID}"`)
  const opener = options.opener === 'rules' ? rig.host.sent[before - 1]! : steered
  rig.host.completeTurn('avatar-1', 'turn-19')
  rig.host.journal.items = [
    runningTurn('turn-20', agentJournalSubmissionKey(opener.clientMessageId), 5)
  ]
  rig.host.journal.submissions = []
  rig.host.working('avatar-1')
  await vi.waitFor(() => expect(rig.runtime.currentTurn()?.turnId).toBe('turn-20'))
  const turn = rig.runtime.currentTurn()
  if (turn === null) {
    throw new Error('The steered approval opened no turn')
  }
  return turn
}

function failingFirstLaunch(harness: ReturnType<typeof createGateHarness>): () => number {
  let starts = 0
  harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'agent.launch', () => {
    starts += 1
    if (starts === 1) {
      throw new AvatarRpcCallError('runtime_error', 'Terminal limit reached')
    }
    return { sessionId: 'reviewer' }
  })
  return () => starts
}

describe('standing rules in the turn your steered approval opens', () => {
  it('retries the ShopScout reviewer under the launch rule after runtime_error', async () => {
    const harness = world(await steeredApproval())
    allow(harness, 'agent.launch')
    const starts = failingFirstLaunch(harness)

    await expect(harness.gate.invoke(SESSION_ID, launch)).rejects.toMatchObject({
      code: 'runtime_error'
    })
    await harness.gate.invoke(SESSION_ID, launch)

    expect(starts()).toBe(2)
    expect(harness.floor.holds).toEqual([])
  })

  it.each<{ name: string; options: { askId?: string; optionId?: string; opener?: 'rules' } }>([
    { name: 'a forged ask id', options: { askId: 'ask_forged-by-agent' } },
    { name: 'a denied card', options: { optionId: 'reject' } },
    { name: 'the rules-update steer that opened the turn', options: { opener: 'rules' } }
  ])('gives no ShopScout authority from $name', async ({ options }) => {
    const harness = world(await steeredApproval(options))
    allow(harness, 'agent.launch')
    await expect(harness.gate.invoke(SESSION_ID, launch)).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(harness.floor.holds[0]?.reasons).toEqual(['out-of-scope', 'inbox-starts-work'])
  })
})

describe('standing rules in the turn a released call outcome opens', () => {
  /** The ShopScout card waits past the reply window, then you answer it; the call runs on its own. */
  async function releasedLaunch(answer: AvatarFloorOutcome) {
    const holds = new AvatarGateHoldIds()
    const harness = world(inboxTurn([]), holds)
    const rig = await running({ stores: harness.stores, ownHolds: holds })
    const starts = failingFirstLaunch(harness)
    harness.gate.deps.heldCallReplyMs = 5
    const answers: ((outcome: AvatarFloorOutcome) => void)[] = []
    harness.gate.deps.holdForYou = (input) => {
      harness.floor.holds.push(input)
      input.onRegistered?.(SHOPSCOUT_ASK)
      return new Promise((resolve) =>
        answers.push((outcome) => {
          if (outcome === 'approved') {
            input.onApproved?.(SHOPSCOUT_ASK)
          }
          resolve(outcome)
        })
      )
    }
    await expect(harness.gate.invoke(SESSION_ID, launch)).resolves.toEqual({
      result: AVATAR_HELD_CALL_RESULT
    })
    answers[0]?.(answer)
    return { harness, rig, starts }
  }

  async function turnFromOutcome(rig: AvatarRig): Promise<AvatarTurnContext> {
    await vi.waitFor(() => expect(rig.host.sent).toHaveLength(1))
    expect(rig.host.sent[0]?.text).toContain(AVATAR_HELD_CALL_METHOD)
    rig.host.journal.items = [
      runningTurn('turn-21', agentJournalSubmissionKey(rig.host.sent[0]!.clientMessageId), 1)
    ]
    rig.host.working('avatar-1')
    await vi.waitFor(() => expect(rig.runtime.currentTurn()?.turnId).toBe('turn-21'))
    const turn = rig.runtime.currentTurn()
    if (turn === null) {
      throw new Error('The held call outcome opened no turn')
    }
    return turn
  }

  it('retries the failed start under the launch rule in the turn its outcome opens', async () => {
    const { harness, rig, starts } = await releasedLaunch('approved')
    harness.session.turn = await turnFromOutcome(rig)
    expect(starts()).toBe(1)
    allow(harness, 'agent.launch')
    harness.floor.holds.length = 0

    await harness.gate.invoke(SESSION_ID, launch)

    expect(starts()).toBe(2)
    expect(harness.floor.holds).toEqual([])
  })

  it('sends one message for an approval after the reply window, and the next launch still asks', async () => {
    const holds = new AvatarGateHoldIds()
    const harness = world(inboxTurn([]), holds)
    const rig = await running({ stores: harness.stores, ownHolds: holds })
    rigs.push(rig)
    allow(harness, 'agent.launch')
    harness.gate.deps.heldCallReplyMs = 5
    let finishLaunch: () => void = () => {}
    harness.rpc.on(
      AVATAR_LOCAL_HOST_ID,
      'agent.launch',
      () =>
        new Promise((resolve) => {
          finishLaunch = () => resolve({ sessionId: 'reviewer' })
        })
    )
    let approve: () => void = () => {}
    const fixtureHold = harness.gate.deps.holdForYou
    harness.gate.deps.holdForYou = (input) => {
      harness.floor.holds.push(input)
      input.onRegistered?.(SHOPSCOUT_ASK)
      return new Promise((resolve) => {
        approve = () => {
          input.onApproved?.(SHOPSCOUT_ASK)
          resolve('approved')
        }
      })
    }
    await expect(harness.gate.invoke(SESSION_ID, launch)).resolves.toEqual({
      result: AVATAR_HELD_CALL_RESULT
    })

    // you press Approve in Needs you after the call was released, while the start is still running
    rig.stores.inbox.save(approvalRow(SHOPSCOUT_ASK))
    rig.stores.log.append({
      kind: 'user-acted',
      target: null,
      body: { method: 'needsYou.answer', itemId: ITEM_ID, answer: { optionId: 'approve' } }
    })
    approve()
    await vi.waitFor(() =>
      expect(harness.rpc.calls.filter((call) => call.method === 'agent.launch')).toHaveLength(1)
    )
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(rig.host.sent).toEqual([])

    harness.gate.deps.holdForYou = fixtureHold
    harness.floor.holds.length = 0
    await expect(harness.gate.invoke(SESSION_ID, launch)).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(harness.floor.holds[0]?.reasons).toEqual(expect.arrayContaining(['out-of-scope']))

    finishLaunch()
    await vi.waitFor(() => expect(rig.host.sent).toHaveLength(1))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(rig.host.sent).toHaveLength(1)
    expect(rig.host.sent[0]?.text).toContain(AVATAR_HELD_CALL_METHOD)
    expect(rig.host.sent[0]?.text).not.toContain('"method":"avatar.answer"')
  })

  it('sends one message for a late approval of a card with no target, and grants nothing by it', async () => {
    const holds = new AvatarGateHoldIds()
    const harness = world(inboxTurn([]), holds)
    const rig = await running({ stores: harness.stores, ownHolds: holds })
    harness.gate.deps.heldCallReplyMs = 5
    let approve: () => void = () => {}
    harness.gate.deps.holdForYou = (input) => {
      harness.floor.holds.push(input)
      input.onRegistered?.(SHOPSCOUT_ASK)
      return new Promise((resolve) => {
        approve = () => {
          input.onApproved?.(SHOPSCOUT_ASK)
          resolve('approved')
        }
      })
    }
    await expect(
      harness.gate.invoke(SESSION_ID, {
        verb: 'agent.message',
        args: { target: { kind: 'terminal', handle: PANDO_TERMINAL }, text: PANDO_MESSAGE }
      })
    ).resolves.toEqual({ result: AVATAR_HELD_CALL_RESULT })
    expect(harness.floor.holds[0]?.worktreeId).toBeNull()

    rig.stores.inbox.save(approvalRow(SHOPSCOUT_ASK))
    rig.stores.log.append({
      kind: 'user-acted',
      target: null,
      body: { method: 'needsYou.answer', itemId: ITEM_ID, answer: { optionId: 'approve' } }
    })
    approve()

    // the answer was logged first, so an avatar.answer would be the first message sent
    const turn = await turnFromOutcome(rig)
    expect(harness.agent.terminalWrites).toEqual([PANDO_TERMINAL])
    expect(rig.host.sent).toHaveLength(1)
    expect(rig.host.sent[0]?.text).not.toContain('"method":"avatar.answer"')
    expect(turn.approvedTargetKeys ?? []).toEqual([])
  })

  it('gives nothing from an outcome naming an ask the gate never saw approved', async () => {
    const holds = new AvatarGateHoldIds()
    holds.remember(SHOPSCOUT_ASK, `worktree:${AVATAR_LOCAL_HOST_ID}:${SHOPSCOUT}`)
    const harness = world(inboxTurn([]), holds)
    const rig = await running({ stores: harness.stores, ownHolds: holds })
    harness.stores.log.append({
      kind: 'held',
      target: null,
      body: {
        method: AVATAR_HELD_CALL_METHOD,
        verb: 'agent.launch',
        host: AVATAR_LOCAL_HOST_ID,
        approvedAskId: SHOPSCOUT_ASK,
        outcome: 'failed',
        message: 'Terminal limit reached'
      }
    })
    harness.session.turn = await turnFromOutcome(rig)
    allow(harness, 'agent.launch')
    await expect(harness.gate.invoke(SESSION_ID, launch)).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(harness.floor.holds[0]?.reasons).toEqual(['out-of-scope', 'inbox-starts-work'])
  })
})
