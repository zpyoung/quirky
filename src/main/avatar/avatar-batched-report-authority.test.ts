import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { AvatarTurnContext } from './avatar-gate-contract'
import {
  BILLING_WORKTREE,
  WEB_WORKTREE,
  SESSION_ID,
  createGateHarness,
  inboxTurn,
  userTurn
} from './avatar-gate.test-fixture'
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
const ROUNDTABLE_REPO = 'f0efc46b-73fd-458a-a059-25b4d9c04a14'
const WORKSPACES = '/Users/zpyoung/.workday-copy/home/quirky/workspaces'
const SHOPSCOUT = `${SHOPSCOUT_REPO}::${WORKSPACES}/workday-shopscout/wrk6-27-never-show-again`
const WRK37 = `${RUNEWRIGHT_REPO}::${WORKSPACES}/workday-runewright/wrk-37-pause-when-i-leave`
const WRK38 = `${RUNEWRIGHT_REPO}::${WORKSPACES}/workday-runewright/wrk-38-all-the-keys`
const PANDO = `${PANDO_REPO}::/Users/zpyoung/.workday-copy/projects/workday-pando`
const PANDO_DIRTY = `${PANDO_REPO}::${WORKSPACES}/workday-pando/list-uncommitted-only`
const ROUNDTABLE = `${ROUNDTABLE_REPO}::${WORKSPACES}/workday-group-chat/keep-half-typed-message`
const PANDO_TERMINAL = 'term_342c2a11-76e5-4c4d-a8cb-d28d993debcb'
const RUNEWRIGHT_TERMINAL = 'term_9ed4b8c5-50e0-43ad-8315-ffd3462129a5'

const SHOPSCOUT_PROMPT = `From the user's avatar, on this computer. Review https://github.com/zpyoung/workday-shopscout/pull/66 (WRK6-27, already filed in project:github:zpyoung/workday-shopscout; link your work there). The user's words: "some offers keep coming back that I never want to see again. Give me a 'Never show this again' on an offer, and a way to undo it." Check that a hidden offer really stays gone when it turns up again, that undo works right away and later from the Hidden offers list, and look at what happens to a price watch on a hidden offer (the builder says it is kept and keeps using checks until deleted). Fix what you find and push to the PR. Merge when you're satisfied and the 'mac / ...' statuses are green on the final head; don't loosen GitHub rules or force it. Facebook Marketplace stays off and nobody runs a live Facebook search. Don't update the user's running ShopScout. Finish your turn with the result, how to try it, and anything about watches or paid checks the user should know.`
const WRK37_PROMPT = `From the user's avatar, on this computer. Review https://github.com/zpyoung/workday-runewright/pull/51 (WRK-37, already filed in project:github:zpyoung/workday-runewright; link your work there). What the user asked: "If I click away from the game or switch tabs in the middle of a wave, the wave should wait for me and say it's paused. I press a key or click to go on." Check it really does that, fix what you find and push to the PR. DO NOT MERGE: the user wants to look first. Another PR for WRK-38 (? shows all keys) may also touch App.tsx. On this Mac run only the feature's own tests, never the whole browser suite. Finish your turn with what you found, the PR link and how to try it.`
const WRK38_PROMPT = `From the user's avatar, on this computer. Review https://github.com/zpyoung/workday-runewright/pull/52 (WRK-38, already filed in project:github:zpyoung/workday-runewright; link your work there). What the user asked: "Press ? anywhere and show every key and what it does on one page, and close it with Esc." Check every key is listed and correct, ? opens it anywhere and Esc closes it; fix what you find and push to the PR. PR #51 (WRK-37, pause when the window loses focus) adds 'press a key or click to go on': whichever of #51 and #52 merges second should add that line to KeysPage.tsx, so say in your PR whether it's in. DO NOT MERGE: the user wants to look first. On this Mac run only the feature's own tests, never the whole browser suite. Finish your turn with what you found, the PR link and how to try it.`
const PANDO_MESSAGE = `From the user's avatar. I can't see the whole Ready list on your screen. Send me just the ready worktrees as your finish report (the same quirky chat ping way, using the report token in your original instructions), compact: folder names only, comma-separated, for those under /Users/zpyoung/.workday-copy/home/quirky/workspaces/workday-pando/, and full absolute paths for any that are elsewhere. Include list-uncommitted-only if it has nothing built and no active agent. State the count. Still read only: remove nothing.`

const harnesses: ReturnType<typeof createGateHarness>[] = []

afterEach(() => {
  for (const terminal of [PANDO_TERMINAL, RUNEWRIGHT_TERMINAL]) {
    const wait = pendingAvatarChatReport(avatarTerminalReportKey(terminal))
    if (wait !== null) {
      endAvatarChatReportWait(wait)
    }
  }
  for (const harness of harnesses.splice(0)) {
    harness.stores.database.close()
  }
})

function world(turn: AvatarTurnContext) {
  const harness = createGateHarness(turn)
  harnesses.push(harness)
  const worktrees = [
    { id: SHOPSCOUT, repoId: SHOPSCOUT_REPO },
    { id: WRK37, repoId: RUNEWRIGHT_REPO },
    { id: WRK38, repoId: RUNEWRIGHT_REPO },
    { id: PANDO, repoId: PANDO_REPO },
    { id: PANDO_DIRTY, repoId: PANDO_REPO },
    { id: ROUNDTABLE, repoId: ROUNDTABLE_REPO }
  ]
  harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'worktree.list', () => ({ worktrees }))
  harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'worktree.show', (params) => {
    const { worktree: id } = z.object({ worktree: z.string() }).parse(params)
    const worktree = worktrees.find((row) => row.id === id)
    if (worktree === undefined) {
      throw new AvatarRpcCallError('selector_not_found', `No worktree ${id}`)
    }
    return { worktree }
  })
  harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'terminal.list', () => ({
    terminals: [
      { handle: PANDO_TERMINAL, worktreeId: PANDO },
      { handle: RUNEWRIGHT_TERMINAL, worktreeId: WRK37 }
    ]
  }))
  return harness
}

function allow(harness: ReturnType<typeof createGateHarness>, verb: string, text: string): void {
  harness.stores.rules.add(
    {
      text,
      kind: 'action',
      action: { verb, effect: 'allow' },
      scope: { kind: 'global', id: null }
    },
    'user'
  )
}

const launch = (worktree: string, prompt: string) => ({
  verb: 'agent.launch',
  args: { worktree, agent: 'codex', prompt }
})
const key = (worktree: string) => `worktree:local:${worktree}`

function allowLaunch(harness: ReturnType<typeof createGateHarness>): void {
  allow(
    harness,
    'agent.launch',
    "Don't ask before starting agents: when the user asks for work, that is a yes."
  )
}

describe('standing authority during batched project reports', () => {
  it.each([
    {
      worktree: SHOPSCOUT,
      prompt: SHOPSCOUT_PROMPT,
      sources: [PANDO_DIRTY, ROUNDTABLE, SHOPSCOUT]
    },
    { worktree: WRK37, prompt: WRK37_PROMPT, sources: [WRK37, PANDO] },
    { worktree: WRK38, prompt: WRK38_PROMPT, sources: [PANDO, WRK38] }
  ])('starts the requested Codex in $worktree despite other project reports', async (row) => {
    const harness = world(inboxTurn(row.sources.map(key)))
    allowLaunch(harness)
    harness.floor.outcome = 'declined'
    if (row.worktree === WRK37) {
      harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'terminal.read', () => ({
        text: "WRK-37 wasn't on main, so I built it: https://github.com/zpyoung/workday-runewright/pull/51. Its 10 tests, typecheck, lint and the mac checks pass. Not merged; next is your Codex review. WRK-38 may also touch App.tsx. Try: pnpm dev, Run wave, then switch tabs and come back."
      }))
      await harness.gate.invoke(SESSION_ID, {
        verb: 'agent.read',
        args: { target: { kind: 'terminal', handle: RUNEWRIGHT_TERMINAL } }
      })
    }

    await harness.gate.invoke(SESSION_ID, launch(row.worktree, row.prompt))

    expect(harness.floor.holds).toEqual([])
    expect(harness.rpc.calls.find((call) => call.method === 'agent.launch')?.params).toMatchObject({
      target: { kind: 'existing', worktree: row.worktree },
      agent: 'codex',
      prompt: { text: row.prompt, delivery: 'submit' }
    })
  })

  it.each([PANDO_TERMINAL, RUNEWRIGHT_TERMINAL])(
    'messages reporting terminal %s when Runewright and Pando woke together',
    async (handle) => {
      const harness = world(inboxTurn([key(WRK37), key(PANDO)]))
      allow(
        harness,
        'agent.message',
        "Don't ask before messaging agents: when the user asks for work, that is a yes."
      )
      harness.floor.outcome = 'declined'

      await harness.gate.invoke(SESSION_ID, {
        verb: 'agent.message',
        args: { target: { kind: 'terminal', handle }, text: PANDO_MESSAGE }
      })

      expect(harness.floor.holds).toEqual([])
      expect(harness.agent.terminalWrites).toEqual([handle])
      expect(
        harness.rpc.calls.find((call) => call.method === 'terminal.send')?.params
      ).toMatchObject({
        terminal: handle,
        text: `From your avatar:\n${PANDO_MESSAGE}`,
        agentPrompt: true
      })
    }
  )

  it.each([
    ['no-longer-a-target', key(WRK37)],
    [key('deleted-worktree'), key(WRK37)],
    [key(WRK37), key('deleted-worktree')],
    [`worktree:runtime:elsewhere:${WRK38}`, key(WRK37)],
    ['automation:local:no-repository', key(PANDO), key(WRK37)]
  ])(
    'skips unrelated or unreadable sources in %j and still matches a sibling worktree',
    async (...keys) => {
      const harness = world(inboxTurn(keys))
      harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'automation.show', () => ({
        automation: { id: 'no-repository' }
      }))
      allowLaunch(harness)
      harness.floor.outcome = 'declined'

      await harness.gate.invoke(SESSION_ID, launch(WRK38, WRK38_PROMPT))

      expect(harness.floor.holds).toEqual([])
      expect(harness.rpc.calls.some((call) => call.method === 'agent.launch')).toBe(true)
    }
  )

  it.each([
    [key(WRK37), key(PANDO)],
    [key('deleted-worktree')],
    [`worktree:runtime:elsewhere:${SHOPSCOUT}`],
    []
  ])('still asks before starting in ShopScout when no source covers it: %j', async (...keys) => {
    const harness = world(inboxTurn(keys))
    allowLaunch(harness)
    harness.floor.outcome = 'declined'

    await expect(
      harness.gate.invoke(SESSION_ID, launch(SHOPSCOUT, SHOPSCOUT_PROMPT))
    ).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })

    expect(harness.floor.holds[0]?.reasons).toEqual(['out-of-scope', 'inbox-starts-work'])
    expect(harness.rpc.calls.some((call) => call.method === 'agent.launch')).toBe(false)
  })

  it('still asks to start new work without a standing rule, even when the project reported', async () => {
    const harness = world(inboxTurn([key(PANDO), key(SHOPSCOUT)]))
    harness.floor.outcome = 'declined'

    await expect(
      harness.gate.invoke(SESSION_ID, launch(SHOPSCOUT, SHOPSCOUT_PROMPT))
    ).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })

    expect(harness.floor.holds[0]?.reasons).toEqual(['out-of-scope', 'inbox-starts-work'])
    expect(harness.rpc.calls.some((call) => call.method === 'agent.launch')).toBe(false)
  })

  it('still asks before messaging Pando in a mixed wake without a messaging rule', async () => {
    const harness = world(inboxTurn([key(WRK37), key(PANDO)]))
    harness.floor.outcome = 'declined'

    await expect(
      harness.gate.invoke(SESSION_ID, {
        verb: 'agent.message',
        args: { target: { kind: 'terminal', handle: PANDO_TERMINAL }, text: PANDO_MESSAGE }
      })
    ).rejects.toMatchObject({ code: 'avatar_floor_declined' })

    expect(harness.floor.holds[0]?.reasons).toEqual(['out-of-scope'])
    expect(harness.agent.terminalWrites).toEqual([])
    expect(harness.rpc.calls.some((call) => call.method === 'terminal.send')).toBe(false)
  })

  it('still asks before steering a Pando loop in a mixed wake without a standing rule', async () => {
    const harness = world(inboxTurn([key(WRK37), key(PANDO)]))
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'loops:get', () => ({
      id: 'pando-loop',
      worktreeId: PANDO
    }))
    harness.floor.outcome = 'declined'

    await expect(
      harness.gate.invoke(SESSION_ID, {
        verb: 'loops:steer',
        args: { loopId: 'pando-loop', text: PANDO_MESSAGE }
      })
    ).rejects.toMatchObject({ code: 'avatar_floor_declined' })

    expect(harness.floor.holds[0]?.reasons).toEqual(['out-of-scope'])
    expect(harness.rpc.calls.some((call) => call.method === 'loops:steer')).toBe(false)
  })

  it("leaves the owner's typed request under its standing rule unchanged", async () => {
    const harness = world(
      userTurn(
        'For the two Runewright ones: have them reviewed as planned, but leave the merging to me. I want to look first.'
      )
    )
    allowLaunch(harness)
    harness.floor.outcome = 'declined'

    await harness.gate.invoke(SESSION_ID, launch(WRK37, WRK37_PROMPT))

    expect(harness.floor.holds).toEqual([])
    expect(harness.rpc.calls.some((call) => call.method === 'agent.launch')).toBe(true)
  })

  it('keeps plugin writes behind approval even with matching and unrelated waking projects', async () => {
    const { harness, call, saved } = setupIssueAction()
    harness.session.turn = inboxTurn([key(WEB_WORKTREE), key(BILLING_WORKTREE)])
    allow(harness, 'plugins.runAction', 'Allow plugin writes')
    harness.floor.outcome = 'declined'

    await expect(harness.gate.invoke(SESSION_ID, call)).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })

    expect(harness.floor.holds[0]?.reasons).toContain('out-of-scope')
    expect(saved).toEqual([])
  })
})
