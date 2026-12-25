import { randomUUID } from 'node:crypto'
import { beforeEach, describe, expect, it } from 'vitest'
import { AvatarGateError } from '../avatar/avatar-gate-contract'
import { childAssignmentId } from '../bots/bot-assignment-rules'
import type { BotAssignmentRow } from '../bots/bot-assignment-store'
import { BotDeliveryStore } from '../bots/bot-delivery-store'
import type { MercuryDispatchOrigin } from '../mercury/mercury-dispatch-origins'
import {
  BUDGET,
  FIRST,
  PR_URL,
  SECOND,
  mercuryAssignmentWorld,
  type AssignmentTree,
  type MercuryAssignmentWorld
} from './__fixtures__/mercury-assignment-world'
import { mercuryScopedTools, mercuryToolCatalog } from './mercury-tool-catalog'
import {
  MercuryToolRefusal,
  type MercuryCallOrigin,
  type MercuryToolCaller
} from './mercury-tool-contract'
import { MercuryProposalService } from './mercury-proposal-service'
import { MercuryProposalStore } from './mercury-proposal-store'

let world: MercuryAssignmentWorld
let tree: AssignmentTree

type Outcome =
  | { ok: true; result: Record<string, unknown> }
  | { ok: false; code: string; message: string }

/** One call in a fresh turn Quirky recorded as `origin`, as the bridge would hand it over. */
async function call(
  botId: string,
  sessionId: string,
  tool: string,
  args: Record<string, unknown>,
  origin: MercuryDispatchOrigin | null,
  header: MercuryCallOrigin = origin?.kind === 'owner' ? 'interactive' : 'unattended'
): Promise<Outcome> {
  const turnId = randomUUID()
  world.turns.admit(sessionId, turnId, origin)
  const caller: MercuryToolCaller = {
    role: 'bot',
    slot: { quirkyProfileId: 'profile', role: 'bot', botId },
    profileKey: `profile-${botId}`,
    sessionId,
    mercurySessionId: `mercury-${sessionId}`,
    turnId,
    origin: header,
    scope: 'propose'
  }
  const found = world.tools.find((entry) => entry.name === tool)
  if (!found) {
    throw new Error(`no tool ${tool}`)
  }
  try {
    const result = await found.run(caller, args)
    return { ok: true, result: Object(result) }
  } catch (error) {
    if (error instanceof MercuryToolRefusal || error instanceof AvatarGateError) {
      return { ok: false, code: error.code, message: error.message }
    }
    throw error
  } finally {
    world.turns.end(sessionId, turnId)
  }
}

function fixResult(resultId: string, commitSha: string, attempt = 1): Record<string, unknown> {
  return {
    assignmentId: tree.fix.assignmentId,
    resultId,
    attempt,
    summary: 'Guarded the redirect',
    commitSha,
    prUrl: PR_URL
  }
}

function checks(commitSha: string, kind = 'checks'): Record<string, unknown> {
  return {
    assignmentId: tree.fix.assignmentId,
    fromAssignmentId: tree.watch.assignmentId,
    kind,
    verdict: 'pass',
    commitSha
  }
}

function current(row: BotAssignmentRow): BotAssignmentRow {
  return world.assignments.require(row.assignmentId)
}

beforeEach(() => {
  world = mercuryAssignmentWorld({ now: Date.parse('2026-12-13T10:00:00Z') })
  tree = world.tree()
})

describe('Mercury bot assignment tools', () => {
  it('lets the fixer report its own work once from the wake Quirky sent for it', async () => {
    const chat = world.chatOn('fixer', tree.fix)
    const wake = world.wake(tree.fix)
    const reported = await call(
      'fixer',
      chat,
      'quirky_assignment_result',
      fixResult('fix-1', FIRST),
      wake
    )
    expect(reported).toMatchObject({ ok: true, result: { status: 'accepted' } })
    expect(current(tree.fix).headSha).toBe(FIRST)
    // a second delivery of the same result is the same result, never a second one
    const again = await call(
      'fixer',
      chat,
      'quirky_assignment_result',
      fixResult('fix-1', FIRST),
      wake
    )
    expect(again).toMatchObject({ ok: true, result: { status: 'duplicate' } })
    const changed = await call(
      'fixer',
      chat,
      'quirky_assignment_result',
      { ...fixResult('fix-1', FIRST), summary: 'Something else' },
      wake
    )
    expect(changed).toMatchObject({ ok: false, message: expect.stringMatching(/^conflict:/) })
    const otherAttempt = await call(
      'fixer',
      chat,
      'quirky_assignment_result',
      fixResult('fix-2', FIRST, 2),
      wake
    )
    expect(otherAttempt).toMatchObject({
      ok: false,
      message: expect.stringMatching(/^stale-attempt:/)
    })
    // a retry retires the wake attempt 1 was sent with, even for a call naming attempt 2
    await world.assignments.retry({ kind: 'bot', botId: 'lead' }, tree.fix.assignmentId)
    expect(
      await call('fixer', chat, 'quirky_assignment_result', fixResult('fix-3', FIRST, 2), wake)
    ).toMatchObject({ ok: false, message: expect.stringContaining('sent for attempt 1') })
    expect(
      await call('fixer', chat, 'quirky_assignment_result', fixResult('fix-3', FIRST, 2), {
        ...world.wake(tree.fix),
        attempt: null
      })
    ).toMatchObject({ ok: false, message: expect.stringContaining('sent for attempt unknown') })
    expect(
      await call(
        'fixer',
        chat,
        'quirky_assignment_result',
        fixResult('fix-3', FIRST, 2),
        world.wake(tree.fix)
      )
    ).toMatchObject({ ok: true, result: { status: 'accepted' } })
  })

  it("records the shepherd's checks at the exact head, refuses an older commit, and completes", async () => {
    const fixer = world.chatOn('fixer', tree.fix)
    const shepherd = world.chatOn('shepherd', tree.watch)
    const watchWake = world.wake(tree.watch)
    await call(
      'fixer',
      fixer,
      'quirky_assignment_result',
      fixResult('fix-1', FIRST),
      world.wake(tree.fix)
    )
    expect(
      await call('shepherd', shepherd, 'quirky_assignment_evidence', checks(FIRST), watchWake)
    ).toMatchObject({
      ok: true,
      result: { status: 'accepted' }
    })
    expect(await world.assignments.observePullRequestHead(PR_URL, SECOND)).toBe(1)
    const stale = await call(
      'shepherd',
      shepherd,
      'quirky_assignment_evidence',
      checks(FIRST),
      watchWake
    )
    expect(stale).toMatchObject({ ok: false, message: expect.stringMatching(/^stale-commit:/) })
    // a monitor naming a commit Quirky never observed is refused and moves nothing
    const unobserved = await call(
      'shepherd',
      shepherd,
      'quirky_assignment_evidence',
      checks('c3c3c3c3c3c3c3c3', 'monitor'),
      watchWake
    )
    expect(unobserved).toMatchObject({
      ok: false,
      message: expect.stringMatching(/^stale-commit:/)
    })
    expect(current(tree.fix).headSha).toBe(SECOND)
    expect(
      await call(
        'shepherd',
        shepherd,
        'quirky_assignment_evidence',
        checks(SECOND, 'monitor'),
        watchWake
      )
    ).toMatchObject({ ok: true, result: { status: 'accepted' } })
    await call(
      'shepherd',
      shepherd,
      'quirky_assignment_result',
      {
        assignmentId: tree.watch.assignmentId,
        resultId: 'watch-1',
        attempt: 1,
        summary: 'Green at the head'
      },
      watchWake
    )
    const done = await call(
      'shepherd',
      shepherd,
      'quirky_assignment_complete',
      { assignmentId: tree.watch.assignmentId, revision: current(tree.watch).revision },
      watchWake
    )
    expect(done).toMatchObject({ ok: true, result: { status: 'accepted' } })
    expect(current(tree.watch).state).toBe('done')
  })

  describe('two spellings of one commit', () => {
    const FULL = `a1b2c3d${'e'.repeat(33)}`
    const SHORT = FULL.slice(0, 7)

    const report = (resultId: string, commitSha: string) =>
      call(
        'fixer',
        world.chatOn('fixer', tree.fix),
        'quirky_assignment_result',
        fixResult(resultId, commitSha),
        world.wake(tree.fix)
      )
    const judge = (commitSha: string) =>
      call(
        'shepherd',
        world.chatOn('shepherd', tree.watch),
        'quirky_assignment_evidence',
        checks(commitSha),
        world.wake(tree.watch)
      )
    const fixView = () => world.assignments.view(current(tree.fix))
    const evidenceStates = () => fixView().evidence.map(({ state }) => state)
    const shepherdWakes = () =>
      new BotDeliveryStore(world.database, () => world.clock.now)
        .list('shepherd')
        .map(({ occurrenceKey }) => occurrenceKey)
    const headWake = (commitSha: string) =>
      `assignment:${tree.watch.assignmentId}:head:${tree.fix.assignmentId}:${commitSha}`

    it.each([
      { reported: SHORT, judged: SHORT },
      { reported: SHORT.toUpperCase(), judged: FULL }
    ])(
      'keeps a result at $reported and checks at $judged when the PR refresh names the full id',
      async ({ reported, judged }) => {
        expect(await report('fix-1', reported)).toMatchObject({ ok: true })
        expect(await judge(judged)).toMatchObject({ ok: true })

        expect(await world.assignments.observePullRequestHead(PR_URL, FULL)).toBe(0)
        expect(fixView().result?.resultId).toBe('fix-1')
        expect(evidenceStates()).toEqual(['valid'])
        expect(fixView().blockers).not.toContain('awaiting-checks')
        expect(shepherdWakes()).not.toContain(headWake(FULL))

        expect(await world.assignments.observePullRequestHead(PR_URL, SECOND)).toBe(1)
        expect(fixView().result).toBeNull()
        expect(evidenceStates()).toEqual(['stale'])
        expect(shepherdWakes()).toContain(headWake(SECOND))
      }
    )

    it('keeps checks at the full id when the next result names the short one', async () => {
      await report('fix-1', FIRST)
      expect(await world.assignments.observePullRequestHead(PR_URL, FULL)).toBe(1)
      expect(await judge(FULL)).toMatchObject({ ok: true })

      expect(await report('fix-2', SHORT)).toMatchObject({ ok: true })

      expect(fixView()).toMatchObject({ headSha: FULL, result: { resultId: 'fix-2' } })
      expect(evidenceStates()).toEqual(['valid'])
      expect(fixView().blockers).not.toContain('awaiting-checks')
      expect(shepherdWakes()).not.toContain(headWake(SHORT))
    })
  })

  it('refuses a turn sent for another assignment, bot or budget, or one nobody marked', async () => {
    const shepherd = world.chatOn('shepherd', tree.watch)
    const watchWake = world.wake(tree.watch)
    const refused = async (
      args: Record<string, unknown>,
      origin: MercuryDispatchOrigin | null,
      header?: MercuryCallOrigin
    ) => call('shepherd', shepherd, 'quirky_assignment_evidence', args, origin, header)
    const reviewWake = world.wake(tree.review)
    expect(await refused(checks(FIRST), reviewWake)).toMatchObject({
      ok: false,
      code: 'not_permitted'
    })
    expect(
      await refused({ ...checks(FIRST), fromAssignmentId: tree.review.assignmentId }, watchWake)
    ).toMatchObject({
      ok: false,
      code: 'not_permitted',
      message: expect.stringContaining('acts only on that one')
    })
    expect(await refused(checks(FIRST), { ...watchWake, actor: 'bot:other' })).toMatchObject({
      ok: false,
      message: 'This turn was sent for another profile.'
    })
    expect(await refused(checks(FIRST), { ...watchWake, budgetRef: null })).toMatchObject({
      ok: false,
      message: expect.stringContaining(`spends from ${BUDGET}`)
    })
    expect(
      await refused(checks(FIRST), { ...watchWake, budgetRef: 'usd-micros:99' })
    ).toMatchObject({
      ok: false,
      code: 'not_permitted'
    })
    expect(await refused(checks(FIRST), { ...watchWake, assignmentId: null })).toMatchObject({
      ok: false,
      message: 'Quirky did not send this turn for an assignment.'
    })
    expect(await refused(checks(FIRST), null)).toMatchObject({
      ok: false,
      code: 'origin_unconfirmed'
    })
    expect(await refused(checks(FIRST), watchWake, 'delegated')).toMatchObject({
      ok: false,
      code: 'scope_refused'
    })
    expect(await refused(checks(FIRST), { kind: 'owner' }, 'unattended')).toMatchObject({
      ok: false,
      code: 'origin_unconfirmed'
    })
    // another bot's wake for this very assignment still cannot act for its carrier
    const other = world.chatOn('other', tree.watch, 'other-chat')
    expect(
      await call('other', other, 'quirky_assignment_evidence', checks(FIRST), {
        ...watchWake,
        actor: 'bot:other'
      })
    ).toMatchObject({
      ok: false,
      message: `Only the bot carrying ${tree.watch.assignmentId} acts on it.`
    })
    expect(world.assignments.view(current(tree.fix)).evidence).toEqual([])
  })

  it('refuses work that was canceled or ran past its deadline', async () => {
    const shepherd = world.chatOn('shepherd', tree.watch)
    await world.assignments.cancelAssignment(
      { kind: 'owner' },
      tree.watch.assignmentId,
      'not needed'
    )
    expect(
      await call(
        'shepherd',
        shepherd,
        'quirky_assignment_evidence',
        checks(FIRST),
        world.wake(tree.watch)
      )
    ).toMatchObject({ ok: false, message: `Assignment ${tree.watch.assignmentId} is canceled.` })

    const timed = world.tree('timed', world.clock.now + 60_000)
    const fixer = world.chatOn('fixer', timed.fix, 'fixer-timed')
    world.clock.now += 120_000
    const late = await call(
      'fixer',
      fixer,
      'quirky_assignment_result',
      {
        assignmentId: timed.fix.assignmentId,
        resultId: 'late',
        attempt: 1,
        summary: 'Too late',
        commitSha: FIRST
      },
      world.wake(timed.fix)
    )
    expect(late).toMatchObject({
      ok: false,
      message: expect.stringContaining('ran past its deadline')
    })
    expect(world.assignments.view(current(timed.fix)).result).toBeNull()
  })

  it('refuses what the assignment was never granted, and any broader child', async () => {
    const narrow = world.assignments.delegate(
      { kind: 'bot', botId: 'lead' },
      tree.root.assignmentId,
      {
        assignmentId: childAssignmentId(tree.root.assignmentId, 'narrow'),
        botId: 'shepherd',
        title: 'narrow',
        kind: 'monitor',
        executor: { kind: 'bot', botId: 'shepherd' },
        acceptance: [],
        permittedActions: ['read', 'review'],
        reviewOf: tree.fix.assignmentId
      }
    )
    const shepherd = world.chatOn('shepherd', narrow)
    const monitor = await call(
      'shepherd',
      shepherd,
      'quirky_assignment_evidence',
      { ...checks(FIRST, 'monitor'), fromAssignmentId: narrow.assignmentId },
      world.wake(narrow)
    )
    expect(monitor).toMatchObject({
      ok: false,
      message: `Assignment ${narrow.assignmentId} was not granted monitor.`
    })

    const lead = world.chatOn('lead', tree.root)
    const rootWake = world.wake(tree.root)
    const delegate = (key: string, extra: Record<string, unknown>) =>
      call(
        'lead',
        lead,
        'quirky_assignment_delegate',
        { parentAssignmentId: tree.root.assignmentId, key, title: key, kind: 'research', ...extra },
        rootWake
      )
    expect(
      await delegate('worker', { executor: { kind: 'worker', agent: 'claude' } })
    ).toMatchObject({
      ok: false,
      message: expect.stringContaining('cannot launch development workers')
    })
    expect(
      await delegate('merge', { executor: { kind: 'native' }, permittedActions: ['read', 'merge'] })
    ).toMatchObject({ ok: false, message: expect.stringMatching(/^owner-policy:/) })
    expect(await delegate('research', { executor: { kind: 'native' } })).toMatchObject({
      ok: true,
      result: { assignment: { permittedActions: ['read', 'research'], budgetRef: BUDGET } }
    })
  })

  it("lets the owner's own turn act for the bot, but only on assignments it carries", async () => {
    const lead = world.chatOn('lead', tree.root)
    const own = await call(
      'lead',
      lead,
      'quirky_assignment_delegate',
      {
        parentAssignmentId: tree.root.assignmentId,
        key: 'look',
        title: 'Look for reports',
        kind: 'research',
        executor: { kind: 'native' }
      },
      { kind: 'owner' }
    )
    expect(own).toMatchObject({ ok: true })
    const foreign = await call('lead', lead, 'quirky_assignment_evidence', checks(FIRST), {
      kind: 'owner'
    })
    expect(foreign).toMatchObject({ ok: false, code: 'not_permitted' })
  })

  it('offers the tools to a bot chat that may propose, never to a reading chat or the avatar', () => {
    const sources = {
      gate: null,
      reads: [],
      operations: [],
      proposals: new MercuryProposalService({
        store: new MercuryProposalStore(':memory:'),
        operations: [],
        hold: async () => 'declined',
        actorPermitted: () => false
      }),
      assignments: world.tools
    }
    const bot = mercuryToolCatalog('bot', sources)
    expect(bot.map(({ name, kind }) => `${kind}:${name}`)).toEqual([
      'assignment:quirky_assignment_result',
      'assignment:quirky_assignment_evidence',
      'assignment:quirky_assignment_delegate',
      'assignment:quirky_assignment_complete'
    ])
    expect(mercuryScopedTools(bot, 'read')).toEqual([])
    expect(mercuryScopedTools(bot, 'none')).toEqual([])
    expect(mercuryToolCatalog('avatar', sources)).toEqual([])
  })
})
