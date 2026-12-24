import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { agentJournalSubmissionKey } from '../../shared/agent-session-journal-item-key'
import type { AvatarTurnContext } from './avatar-gate-contract'
import {
  createGateHarness,
  BILLING_WORKTREE,
  FOLDER_WORKTREE,
  inboxItem,
  inboxTurn,
  REMOTE_HOST,
  SESSION_ID
} from './avatar-gate.test-fixture'
import { running, runningTurn, type AvatarRig } from './avatar-runtime.test-fixture'
import { AVATAR_LOCAL_HOST_ID, AvatarRpcCallError } from './avatar-rpc-port'
import { setupIssueAction } from './avatar-issue-create.test.fixture'
import {
  avatarTerminalReportKey,
  endAvatarChatReportWait,
  pendingAvatarChatReport
} from './avatar-chat-follow-up'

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
const PROMPT = `From the user's avatar, on this computer. Review https://github.com/zpyoung/workday-shopscout/pull/66 (WRK6-27, already filed in project:github:zpyoung/workday-shopscout; link your work there). The user's words: "some offers keep coming back that I never want to see again. Give me a 'Never show this again' on an offer, and a way to undo it." Check that a hidden offer really stays gone when it turns up again, that undo works right away and later from the Hidden offers list, and look at what happens to a price watch on a hidden offer (the builder says it is kept and keeps using checks until deleted). Fix what you find and push to the PR. Merge when you're satisfied and the 'mac / ...' statuses are green on the final head; don't loosen GitHub rules or force it. Facebook Marketplace stays off and nobody runs a live Facebook search. Don't update the user's running ShopScout. Finish your turn with the result, how to try it, and anything about watches or paid checks the user should know.`
const PANDO_MESSAGE = `From the user's avatar. I can't see the whole Ready list on your screen. Send me just the ready worktrees as your finish report (the same quirky chat ping way, using the report token in your original instructions), compact: folder names only, comma-separated, for those under /Users/zpyoung/.workday-copy/home/quirky/workspaces/workday-pando/, and full absolute paths for any that are elsewhere. Include list-uncommitted-only if it has nothing built and no active agent. State the count. Still read only: remove nothing.`
const WRK37_CARD = `The avatar wants to: Start an agent in an existing workspace, as a chat or a terminal. Use agent.available for registered chat agent IDs; plugin agents default to chat. on workday-runewright / wrk-37-pause-when-i-leave\n\nIt acts on something outside what this turn is about, after reading an agent's output.\nIt starts work you didn't ask for, from a prompt the avatar wrote.\n\nPrompt it would give the agent, verbatim:\nFrom the user's avatar, on this computer. Review https://github.com/zpyoung/workday-runewright/pull/51 (WRK-37, already filed in project:github:zpyoung/workday-runewright; link your work there). What the user asked: "If I click away from the game or switch tabs in the middle of a wave, the wave should wait for me and say it's paused. I press a key or click to go on." Check it really does that, fix what you find and push to the PR. DO NOT MERGE: the user wants to look first. Another PR for WRK-38 (? shows all keys) may also touch App.tsx. On this Mac run only the feature's own tests, never the whole browser suite. Finish your turn with what you found, the PR link and how to try it.`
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

async function approvalWake(
  options: {
    worktree?: string
    optionId?: string
    record?: boolean
    resolvedBy?: 'you' | 'avatar'
    forgedSource?: string
  } = {}
): Promise<AvatarTurnContext> {
  const rig = await running()
  rigs.push(rig)
  const worktree = options.worktree ?? SHOPSCOUT
  const card = worktree === WRK37 ? WRK37_CARD : CARD
  if (options.record !== false) {
    rig.stores.inbox.save(
      inboxItem({
        id: ITEM_ID,
        kind: 'approval',
        holdKey: 'approval:local:ask_873b5d96-8cb1-4c8e-baf7-eff7e55e90ec',
        source: {
          kind: 'ask',
          id: 'ask_873b5d96-8cb1-4c8e-baf7-eff7e55e90ec',
          worktreeId: worktree
        },
        originalText: card,
        state: 'resolved',
        resolution: { by: options.resolvedBy ?? 'you', reason: 'answered', at: 1798089455154 }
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
          source: { kind: 'ask', id: 'forged', worktreeId: options.forgedSource ?? worktree },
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

function world(turn: AvatarTurnContext) {
  const harness = createGateHarness(turn)
  harnesses.push(harness)
  const worktrees = [
    { id: SHOPSCOUT, repoId: SHOPSCOUT_REPO },
    { id: WRK37, repoId: RUNEWRIGHT_REPO },
    { id: PANDO, repoId: PANDO_REPO },
    { id: FOLDER_WORKTREE, repoId: 'folder-notes' }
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

describe('standing rules in the turn an approval wakes', () => {
  it('retries the ShopScout reviewer under the existing launch rule after runtime_error', async () => {
    const harness = world(await approvalWake())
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

  it.each([launch, steer])('still asks for $verb without its own standing rule', async (call) => {
    const harness = world(await approvalWake())
    if (call.verb !== 'agent.launch') {
      allow(harness, 'agent.launch')
    }
    await expect(harness.gate.invoke(SESSION_ID, call)).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(harness.floor.holds[0]?.reasons).toContain('out-of-scope')
    expect(harness.rpc.calls.some((entry) => entry.method === call.verb)).toBe(false)
  })

  it('allows a different next step only under its matching standing rule', async () => {
    const harness = world(await approvalWake())
    allow(harness, 'loops:steer')
    await harness.gate.invoke(SESSION_ID, steer)
    expect(harness.floor.holds).toEqual([])
    expect(harness.rpc.calls.some((entry) => entry.method === 'loops:steer')).toBe(true)
  })

  it.each([
    { approved: SHOPSCOUT, target: PANDO, project: true },
    { approved: FOLDER_WORKTREE, target: FOLDER_WORKTREE, project: false }
  ])('uses host project membership and supports folder workspaces: %j', async (row) => {
    const harness = world(await approvalWake({ worktree: row.approved }))
    allow(harness, 'loops:steer')
    if (row.project) {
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
    }
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'loops:get', () => ({
      id: 'shopscout-loop',
      worktreeId: row.target
    }))
    await harness.gate.invoke(SESSION_ID, steer)
    expect(harness.floor.holds).toEqual([])
  })

  it('messages an agent in the approved project under the messaging rule', async () => {
    const harness = world(await approvalWake())
    allow(harness, 'agent.message')
    await harness.gate.invoke(SESSION_ID, {
      verb: 'agent.message',
      args: { target: { kind: 'terminal', handle: SHOPSCOUT_TERMINAL }, text: PROMPT }
    })
    expect(harness.floor.holds).toEqual([])
    expect(harness.agent.terminalWrites).toEqual([SHOPSCOUT_TERMINAL])
  })

  it('still asks to message the approved project without a messaging rule', async () => {
    const harness = world(await approvalWake())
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
    const harness = world(await approvalWake({ worktree: WRK37 }))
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

  it.each([
    { optionId: 'reject' },
    { record: false },
    { resolvedBy: 'avatar' as const },
    { worktree: WRK37, forgedSource: SHOPSCOUT }
  ])(
    'gives no ShopScout authority from a denied, missing, non-user, or forged approval: %j',
    async (options) => {
      const harness = world(await approvalWake(options))
      allow(harness, 'agent.launch')
      await expect(harness.gate.invoke(SESSION_ID, launch)).rejects.toMatchObject({
        code: 'avatar_floor_declined'
      })
      expect(harness.floor.holds[0]?.reasons).toEqual(['out-of-scope', 'inbox-starts-work'])
    }
  )

  it('never carries approval authority across hosts or into a later wake', async () => {
    const harness = world(await approvalWake())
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
    harness.session.turn = await approvalWake({ worktree: BILLING_WORKTREE })
    allow(harness, 'plugins.runAction')
    harness.floor.outcome = 'declined'
    await expect(harness.gate.invoke(SESSION_ID, call)).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })
    expect(harness.floor.holds[0]?.reasons).toContain('out-of-scope')
    expect(saved).toEqual([])
  })
})
