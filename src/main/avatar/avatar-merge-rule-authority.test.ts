import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { AvatarTurnContext } from './avatar-gate-contract'
import { SESSION_ID, createGateHarness, inboxTurn } from './avatar-gate.test-fixture'
import { AVATAR_LOCAL_HOST_ID, AvatarRpcCallError } from './avatar-rpc-port'
import { buildAvatarSeed } from '../../shared/avatar/avatar-seed'

// repo and worktree shapes from the round 29 evidence, where the avatar launched on digest-service main
const DIGEST_SERVICE_REPO = '64f3ca8d-bbf8-4480-be4f-6809d5beb5a6'
const WORKSPACES = '/Users/zpyoung/.workday-copy/home/quirky/workspaces'
const DIGEST_MAIN = `${DIGEST_SERVICE_REPO}::/Users/zpyoung/.workday-copy/projects/workday-digest-service`
const SAVE_DAY_SERVICE = `${DIGEST_SERVICE_REPO}::${WORKSPACES}/workday-digest-service/wrk2-30-save-day-service`
const DIGEST_WEB_REPO = 'f12c15ae-19e0-4d9b-938f-7767ab2e18d1'
const DIGEST_WEB_MAIN = `${DIGEST_WEB_REPO}::/Users/zpyoung/.workday-copy/projects/workday-digest-web`
const SAVE_DAY_WEB = `${DIGEST_WEB_REPO}::${WORKSPACES}/workday-digest-web/wrk2-30-save-day-web`
const FLOATING = 'global-floating-terminal'

const LAUNCH_RULE = "Don't ask before starting agents: when the user asks for work, that is a yes."
const RESTART_PROMPT = `WRK2-30 ("Save this day") is merged: workday-digest-service PR #43 and workday-digest-web PR #45. Under the user's standing rule, update the running digest (service and web page) to the new main and restart it. Back up its database first. Start the service the normal way, never with HOME= set in front of the command. Keep its existing settings (including where it finds Pando), and install nothing globally. Don't merge or change code. Use only Claude for any helpers. Then confirm the running page shows the "Save this day" button and that saving a day returns a text file, and end your turn with what you did, or what blocked you.`

const harnesses: ReturnType<typeof createGateHarness>[] = []

afterEach(() => {
  for (const harness of harnesses.splice(0)) {
    harness.stores.database.close()
  }
})

function world(turn: AvatarTurnContext) {
  const harness = createGateHarness(turn)
  harnesses.push(harness)
  const worktrees = [
    { id: DIGEST_MAIN, repoId: DIGEST_SERVICE_REPO, displayName: 'main', branch: 'main' },
    {
      id: SAVE_DAY_SERVICE,
      repoId: DIGEST_SERVICE_REPO,
      displayName: 'wrk2-30-save-day-service',
      branch: 'wrk2-30-save-day-service'
    },
    { id: DIGEST_WEB_MAIN, repoId: DIGEST_WEB_REPO, displayName: 'main', branch: 'main' },
    {
      id: SAVE_DAY_WEB,
      repoId: DIGEST_WEB_REPO,
      displayName: 'wrk2-30-save-day-web',
      branch: 'wrk2-30-save-day-web'
    }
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
  harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'repo.list', () => ({
    repos: [
      { id: DIGEST_SERVICE_REPO, displayName: 'workday-digest-service' },
      { id: DIGEST_WEB_REPO, displayName: 'workday-digest-web' }
    ]
  }))
  harness.stores.rules.add(
    {
      text: LAUNCH_RULE,
      kind: 'action',
      action: { verb: 'agent.launch', effect: 'allow' },
      scope: { kind: 'global', id: null }
    },
    'user'
  )
  return harness
}

const restart = {
  verb: 'agent.launch',
  args: { worktree: DIGEST_MAIN, agent: 'claude', prompt: RESTART_PROMPT }
}

const restartFromWeb = {
  verb: 'agent.launch',
  args: { worktree: DIGEST_WEB_MAIN, agent: 'claude', prompt: RESTART_PROMPT }
}

const ruleLimit = `Your rule "${LAUNCH_RULE}" doesn't cover this. After an agent reports back, this rule only covers work in the project it came from. Work in another project still asks you first.`

describe('a confirmed rule acting on a digest merge', () => {
  it('restarts the digest without a card when the merge notice for its project wakes the avatar', async () => {
    const harness = world(inboxTurn([`worktree:local:${SAVE_DAY_SERVICE}`]))

    await harness.gate.invoke(SESSION_ID, restart)

    expect(harness.floor.holds).toEqual([])
    expect(harness.rpc.calls.some((call) => call.method === 'agent.launch')).toBe(true)
  })

  it("says why the rule doesn't count when the workstream's floating terminal reported the merge", async () => {
    const harness = world(inboxTurn([`worktree:local:${FLOATING}`]))
    harness.floor.outcome = 'declined'

    await expect(harness.gate.invoke(SESSION_ID, restart)).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })

    const hold = harness.floor.holds[0]
    expect(hold?.reasons).toEqual(['out-of-scope', 'inbox-starts-work'])
    expect(hold?.summary).toBe(
      'Start an agent in an existing workspace, as a chat or a terminal on workday-digest-service / main'
    )
    expect(hold?.ruleLimit).toBe(ruleLimit)
  })

  // in round 29 "#45 was merged" (digest-web) arrived over a minute before "#43 was merged"
  it('restarts from the web project when its merge notice comes first', async () => {
    const harness = world(inboxTurn([`worktree:local:${SAVE_DAY_WEB}`]))

    await harness.gate.invoke(SESSION_ID, restartFromWeb)

    expect(harness.floor.holds).toEqual([])
    expect(harness.rpc.calls.some((call) => call.method === 'agent.launch')).toBe(true)
  })

  it('still asks for a launch on digest-service when only the web merge notice woke the avatar', async () => {
    const harness = world(inboxTurn([`worktree:local:${SAVE_DAY_WEB}`]))
    harness.floor.outcome = 'declined'

    await expect(harness.gate.invoke(SESSION_ID, restart)).rejects.toMatchObject({
      code: 'avatar_floor_declined'
    })

    expect(harness.floor.holds[0]?.ruleLimit).toBe(ruleLimit)
  })

  it("tells the avatar to act on Quirky's merge notice in that notice's project, and when to wait", () => {
    const seed = buildAvatarSeed({
      mode: 'fresh',
      now: Date.parse('2026-12-24T13:14:00Z'),
      rules: [],
      directives: [],
      openItems: [],
      recentLog: []
    })

    expect(seed).toContain(
      "act on Quirky's own merge notice for that review, not on an agent's report that it merged"
    )
    expect(seed).toContain(
      'Start the work in a workspace of the project the notice came from, even when it also touches another project'
    )
    expect(seed).toContain('when several notices belong to the same change, start it once')
    expect(seed).toContain(
      'If the report comes first and the merged review has one, tell the user in one line that the work follows once Quirky sees the merge'
    )
    expect(seed).toContain('If it has none, act on the report and let Quirky ask the user.')
  })
})
