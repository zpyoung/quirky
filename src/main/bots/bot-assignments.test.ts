import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type {
  BotAssignmentEvidenceRef,
  BotAssignmentExecutor,
  BotAssignmentKind
} from '../../shared/bots/bot-assignment-types'
import type { BotDefinition } from '../../shared/bots/bot-types'
import { BOT_OPEN_ITEM_STATUSES } from '../../shared/bots/bot-types'
import type { BotWorker } from '../../shared/bots/bot-worker'
import type { BotWorkerProbe, BotWorkerStopOutcome } from '../../shared/bots/bot-worker-control'
import type { MercuryProfileRef } from '../mercury/mercury-profile-store'
import { assignmentGrantContributor, MERCURY_DELEGATION_TOOL } from './bot-assignment-grant'
import { BotAssignments } from './bot-assignment-outcomes'
import { MercuryAssignmentConflict } from '../mercury-tools/mercury-assignment-port'
import { BotAssignmentRefusal, childAssignmentId, knownActions } from './bot-assignment-rules'
import type { BotAssignmentRow, BotAssignmentWorkerLink } from './bot-assignment-store'
import { BotDatabase } from './bot-database'
import { BotDeliveryStore } from './bot-delivery-store'
import { BotStore } from './bot-store'

const LEAD = { kind: 'bot', botId: 'lead' } as const
const REVIEWER = { kind: 'bot', botId: 'reviewer' } as const
const SHEPHERD = { kind: 'bot', botId: 'shepherd' } as const
const OWNER = { kind: 'owner' } as const
const PR = 'https://github.com/acme/app/pull/7'
const FIRST = 'a1a1a1a1a1a1a1a1'
const SECOND = 'b2b2b2b2b2b2b2b2'

let root: string
let now: number
let database: BotDatabase
let bots: BotStore
let deliveries: BotDeliveryStore
let assignments: BotAssignments
/** The fixture host's view of each worker pane, and every stop it was asked for. */
let panes: Map<string, BotWorkerProbe>
let stopReply: () => BotWorkerStopOutcome
let claimReply: (
  link: BotAssignmentWorkerLink
) => { claim: string; ptyId: string | null } | { refused: string }
let stopped: string[]
let logged: Record<string, unknown>[]
let revocations: string[][]
let revokeFails: boolean
let stopsUnconfirmed: boolean

function bot(id: string): BotDefinition {
  return {
    id,
    name: id,
    instructions: 'Fixture bot; no model runs.',
    channels: ['home'],
    schedule: null,
    template: null,
    model: null,
    paused: false,
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null
  }
}

/** Opens the store on disk, as a fresh launch of Quirky would after a restart. */
function launch(): void {
  database = new BotDatabase(root)
  bots = new BotStore(database, () => now)
  deliveries = new BotDeliveryStore(database, () => now)
  assignments = new BotAssignments({
    database,
    bots,
    deliveries,
    now: () => now,
    // the runtime's closeItem, minus the journal file: idempotent on an item already closed
    closeItem: async (itemId, outcome, note) => {
      const item = bots.getItem(itemId)
      if (item !== null && BOT_OPEN_ITEM_STATUSES.includes(item.status)) {
        bots.saveItem({ ...item, status: outcome, closeNote: note, closedAt: now })
      }
    },
    workers: {
      claim: async (link) => claimReply(link),
      probe: async (link) => panes.get(link.paneKey) ?? { state: 'exited', reason: 'pane-gone' },
      stop: async (link) => {
        stopped.push(link.paneKey)
        const reply = stopReply()
        if (reply.state === 'stopped') {
          panes.set(link.paneKey, { state: 'exited', reason: 'stopped' })
        }
        return reply
      }
    },
    log: (_botId, body) => logged.push(body),
    revokeDelegation: async (items, outcome) => {
      // the items still open here prove revocation runs before they close
      revocations.push(
        items.map(({ itemId }) => {
          const status = bots.getItem(itemId)?.status
          const open = status !== undefined && BOT_OPEN_ITEM_STATUSES.includes(status)
          return `${itemId}:${open ? 'open' : 'closed'}`
        })
      )
      if (revokeFails) {
        throw new Error('the owner never answered')
      }
      return {
        unconfirmedItemIds:
          stopsUnconfirmed && outcome === 'canceled' ? items.map(({ itemId }) => itemId) : []
      }
    }
  })
}

function restart(): void {
  database.close()
  launch()
}

function worker(paneKey: string, sessionId: string | null, itemId: string): BotWorker {
  return {
    botId: 'lead',
    chatId: 'chat-lead',
    itemId,
    hostId: 'local',
    worktreeId: 'wt-fix',
    agent: 'claude',
    origin: 'owner',
    createdAt: now,
    paneKey,
    sessionId
  }
}

/** A worker the lead launched from an assignment's item chat, live on the fixture host. */
function launchWorker(paneKey: string, sessionId: string | null, row: BotAssignmentRow): void {
  panes.set(paneKey, { state: 'live', ptyId: sessionId === null ? `pty-${paneKey}` : null })
  assignments.linkWorker(worker(paneKey, sessionId, row.itemId), {
    launchHandle: `term_${paneKey}`,
    launcherSessionId: 'bot-session-lead',
    launchProof: null
  })
}

/** The grants the lead's Mercury chat on `row`'s item would be bound with now. */
function grantsFor(row: BotAssignmentRow, botId = 'lead') {
  const sessionId = `chat-${row.assignmentId}`
  if (bots.chatBySession(sessionId) === null) {
    bots.saveChat({
      id: `bchat-${row.assignmentId}`,
      botId: row.botId,
      kind: 'avatar',
      title: row.title,
      sessionId,
      tabId: null,
      itemId: row.itemId,
      createdAt: now,
      lastActiveAt: now
    })
  }
  const ref: MercuryProfileRef = {
    executionHostId: 'local',
    quirkyProfileId: 'profile',
    role: 'bot',
    botId
  }
  return assignmentGrantContributor({
    chatBySession: (id) => bots.chatBySession(id),
    rows: assignments.rows,
    lineage: (entry) => assignments.lineage(entry),
    now: () => now
  })(ref, sessionId)
}

function openRoot(id = 'basg_root'): BotAssignmentRow {
  assignments.open({
    assignmentId: id,
    botId: 'lead',
    title: 'Fix the login loop',
    workstreamId: 'ws_triage',
    parentAssignmentId: null,
    acceptance: ['Reproduced', 'Fix independently reviewed', 'PR checks green'],
    budgetRef: 'usd-micros:50000000'
  })
  return assignments.require(id)
}

type ChildInput = Omit<Partial<Parameters<BotAssignments['delegate']>[2]>, 'kind' | 'executor'> & {
  kind: BotAssignmentKind
  executor: BotAssignmentExecutor
}

function child(
  parent: BotAssignmentRow,
  key: string,
  input: ChildInput,
  caller: { kind: 'bot'; botId: string } = LEAD
): BotAssignmentRow {
  return assignments.delegate(caller, parent.assignmentId, {
    assignmentId: childAssignmentId(parent.assignmentId, key),
    botId: input.executor.kind === 'bot' ? input.executor.botId : parent.botId,
    title: key,
    acceptance: [],
    ...input
  })
}

async function refusal(work: () => unknown): Promise<string> {
  try {
    await work()
  } catch (error) {
    if (error instanceof BotAssignmentRefusal) {
      return error.code
    }
    if (error instanceof MercuryAssignmentConflict) {
      return 'conflict'
    }
    throw error
  }
  throw new Error('expected a refusal')
}

function revision(row: BotAssignmentRow): number {
  return assignments.require(row.assignmentId).revision
}

function wakesFor(botId: string): string[] {
  return deliveries
    .list(botId, [
      'ready',
      'retry',
      'leased',
      'dispatching',
      'accepted',
      'unknown',
      'dead',
      'cancelled'
    ])
    .filter(({ source }) => source === 'assignment')
    .map(({ occurrenceKey }) => occurrenceKey)
}

async function finish(
  row: BotAssignmentRow,
  caller: { kind: 'bot'; botId: string },
  summary: string
) {
  await assignments.submitResult(caller, {
    assignmentId: row.assignmentId,
    resultId: `${row.title}-result`,
    attempt: assignments.require(row.assignmentId).attempt,
    summary
  })
  return assignments.complete(caller, row.assignmentId, revision(row))
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-bot-assignments-'))
  now = Date.parse('2026-12-12T10:00:00Z')
  panes = new Map()
  stopReply = () => ({ state: 'stopped' })
  // the fixture host claims what the lead launched, pinning a terminal's PTY
  claimReply = (link) => ({
    claim: `claim:${link.paneKey}:${link.attempt}`,
    ptyId: link.kind === 'terminal' ? `pty-${link.paneKey}` : null
  })
  stopped = []
  logged = []
  revocations = []
  revokeFails = false
  stopsUnconfirmed = false
  launch()
  for (const id of ['lead', 'reviewer', 'shepherd', 'fixer', 'b1', 'b2', 'b3', 'b4']) {
    bots.saveBot(bot(id))
  }
})

afterEach(async () => {
  database.close()
  await rm(root, { recursive: true, force: true })
})

describe('the bug-triage reference workflow', () => {
  it('reaches a ready result only after independent review and green checks on the final commit', async () => {
    const lead = openRoot()
    expect(wakesFor('lead')).toEqual(['assignment:basg_root:a1'])
    expect(lead.permittedActions).not.toContain('merge')

    const triage = child(lead, 'reproduce', { kind: 'triage', executor: { kind: 'native' } })
    expect(triage.permittedActions).toEqual(['read', 'research'])
    expect(grantsFor(triage)).toEqual([
      { name: MERCURY_DELEGATION_TOOL, source: 'delegation', required: true }
    ])
    expect((await finish(triage, LEAD, 'Reproduced on main')).status).toBe('accepted')

    const fix = child(lead, 'fix', {
      kind: 'implement',
      executor: { kind: 'worker', agent: 'claude' }
    })
    expect(grantsFor(fix)).toEqual([])
    launchWorker('pane-fix', 'session-fix', fix)
    await assignments.submitResult(LEAD, {
      assignmentId: fix.assignmentId,
      resultId: 'fix-1',
      attempt: 1,
      summary: 'Guarded the redirect',
      commitSha: FIRST,
      prUrl: PR
    })
    const review = child(lead, 'review', {
      kind: 'review',
      executor: REVIEWER,
      reviewOf: fix.assignmentId
    })
    const watch = child(lead, 'watch', {
      kind: 'monitor',
      executor: SHEPHERD,
      reviewOf: fix.assignmentId
    })
    expect(wakesFor('reviewer')).toEqual([`assignment:${review.assignmentId}:a1`])
    expect(wakesFor('shepherd')).toEqual([`assignment:${watch.assignmentId}:a1`])

    await assignments.recordEvidence(REVIEWER, {
      assignmentId: fix.assignmentId,
      fromAssignmentId: review.assignmentId,
      kind: 'review',
      verdict: 'pass',
      commitSha: FIRST
    })
    await assignments.recordEvidence(SHEPHERD, {
      assignmentId: fix.assignmentId,
      fromAssignmentId: watch.assignmentId,
      kind: 'checks',
      verdict: 'fail',
      commitSha: FIRST
    })
    // a failed check keeps the fix, and so the whole tree, from being ready
    expect(assignments.view(assignments.require(fix.assignmentId)).blockers).toContain(
      'checks-failed'
    )
    expect(await refusal(() => assignments.complete(LEAD, fix.assignmentId, revision(fix)))).toBe(
      'not-ready'
    )

    // the worker pushes a fix; Quirky's PR refresh sees the new head
    expect(await assignments.observePullRequestHead(PR, SECOND)).toBe(1)
    const moved = assignments.view(assignments.require(fix.assignmentId))
    expect(moved.headSha).toBe(SECOND)
    expect(moved.result).toBeNull()
    expect(moved.evidence.every(({ state }) => state === 'stale')).toBe(true)
    expect(wakesFor('reviewer')).toContain(
      `assignment:${review.assignmentId}:head:${fix.assignmentId}:${SECOND}`
    )
    expect(
      await refusal(() =>
        assignments.recordEvidence(REVIEWER, {
          assignmentId: fix.assignmentId,
          fromAssignmentId: review.assignmentId,
          kind: 'review',
          verdict: 'pass',
          commitSha: FIRST
        })
      )
    ).toBe('stale-commit')

    await assignments.submitResult(LEAD, {
      assignmentId: fix.assignmentId,
      resultId: 'fix-2',
      attempt: 1,
      summary: 'Guarded the redirect and the retry',
      commitSha: SECOND,
      prUrl: PR
    })
    for (const [caller, from, kind] of [
      [REVIEWER, review, 'review'],
      [SHEPHERD, watch, 'checks'],
      [SHEPHERD, watch, 'monitor']
    ] as const) {
      await assignments.recordEvidence(caller, {
        assignmentId: fix.assignmentId,
        fromAssignmentId: from.assignmentId,
        kind,
        verdict: 'pass',
        commitSha: SECOND,
        refs: [{ kind: 'pr', ref: PR }]
      })
    }
    expect((await assignments.complete(LEAD, fix.assignmentId, revision(fix))).status).toBe(
      'accepted'
    )
    expect((await finish(review, REVIEWER, 'Looks right at b2b2')).status).toBe('accepted')
    expect((await finish(watch, SHEPHERD, 'Checks green at b2b2')).status).toBe('accepted')

    const ready = await finish(lead, LEAD, `PR ${PR} at ${SECOND} is ready for your merge decision`)
    expect(ready.status).toBe('accepted')
    expect(ready.view.state).toBe('done')
    expect(bots.getItem(lead.itemId)?.closeNote).toMatch(/^Ready for you:/)
    expect(logged).toContainEqual(
      expect.objectContaining({ event: 'assignment-ready', headSha: null, prUrl: null })
    )
  })

  it('a new commit after the fix finished blocks the root until it is reviewed and checked again', async () => {
    const lead = openRoot()
    const fix = child(lead, 'fix', {
      kind: 'implement',
      executor: { kind: 'worker', agent: 'codex' }
    })
    await assignments.submitResult(LEAD, {
      assignmentId: fix.assignmentId,
      resultId: 'fix-1',
      attempt: 1,
      summary: 'Fixed',
      commitSha: FIRST,
      prUrl: PR
    })
    const review = child(lead, 'review', {
      kind: 'review',
      executor: REVIEWER,
      reviewOf: fix.assignmentId
    })
    const watch = child(lead, 'watch', {
      kind: 'monitor',
      executor: SHEPHERD,
      reviewOf: fix.assignmentId
    })
    for (const [caller, from, kind] of [
      [REVIEWER, review, 'review'],
      [SHEPHERD, watch, 'checks'],
      [SHEPHERD, watch, 'monitor']
    ] as const) {
      await assignments.recordEvidence(caller, {
        assignmentId: fix.assignmentId,
        fromAssignmentId: from.assignmentId,
        kind,
        verdict: 'pass',
        commitSha: FIRST
      })
    }
    await assignments.complete(LEAD, fix.assignmentId, revision(fix))
    await finish(review, REVIEWER, 'ok')
    await finish(watch, SHEPHERD, 'ok')
    await assignments.submitResult(LEAD, {
      assignmentId: lead.assignmentId,
      resultId: 'root-1',
      attempt: 1,
      summary: 'Ready'
    })

    // a monitor naming a commit Quirky never observed moves nothing
    expect(
      await refusal(() =>
        assignments.recordEvidence(SHEPHERD, {
          assignmentId: fix.assignmentId,
          fromAssignmentId: watch.assignmentId,
          kind: 'monitor',
          verdict: 'pass',
          commitSha: SECOND
        })
      )
    ).toBe('stale-commit')
    expect(assignments.require(fix.assignmentId).headSha).toBe(FIRST)
    // Quirky's PR refresh sees the PR move on before the lead completes
    expect(await assignments.observePullRequestHead(PR, SECOND)).toBe(1)
    const blocked = assignments.view(assignments.require(lead.assignmentId))
    expect(blocked.blockers).toEqual(expect.arrayContaining(['evidence-stale', 'awaiting-review']))
    expect(await refusal(() => assignments.complete(LEAD, lead.assignmentId, revision(lead)))).toBe(
      'not-ready'
    )
    expect(assignments.require(lead.assignmentId).state).toBe('open')
  })
})

describe('refusals', () => {
  it('rejects self-review by the implementing bot and by the implementing worker session', async () => {
    const lead = openRoot()
    const fixByBot = child(lead, 'fix-bot', {
      kind: 'implement',
      executor: { kind: 'bot', botId: 'fixer' }
    })
    expect(
      await refusal(() =>
        child(lead, 'self-review', {
          kind: 'review',
          executor: { kind: 'bot', botId: 'fixer' },
          reviewOf: fixByBot.assignmentId
        })
      )
    ).toBe('self-review')

    const fix = child(lead, 'fix', {
      kind: 'implement',
      executor: { kind: 'worker', agent: 'claude' }
    })
    launchWorker('pane-fix', 'session-fix', fix)
    await assignments.submitResult(LEAD, {
      assignmentId: fix.assignmentId,
      resultId: 'fix-1',
      attempt: 1,
      summary: 'Fixed',
      commitSha: FIRST
    })
    const review = child(lead, 'review', {
      kind: 'review',
      executor: { kind: 'worker', agent: 'codex' },
      reviewOf: fix.assignmentId
    })
    // the reviewer turns out to be the same session that wrote the fix
    launchWorker('pane-review', 'session-fix', review)
    expect(
      await refusal(() =>
        assignments.recordEvidence(LEAD, {
          assignmentId: fix.assignmentId,
          fromAssignmentId: review.assignmentId,
          kind: 'review',
          verdict: 'pass',
          commitSha: FIRST
        })
      )
    ).toBe('self-review')
  })

  it('rejects circular delegation, excess depth and excess fan-out', async () => {
    const lead = openRoot()
    const toReviewer = child(lead, 'ask-reviewer', { kind: 'task', executor: REVIEWER })
    expect(
      await refusal(() =>
        child(toReviewer, 'back-to-lead', { kind: 'task', executor: LEAD }, REVIEWER)
      )
    ).toBe('cycle')

    let parent = openRoot('basg_deep')
    for (const [index, id] of ['b1', 'b2', 'b3'].entries()) {
      parent = child(
        parent,
        `level-${index}`,
        { kind: 'task', executor: { kind: 'bot', botId: id } },
        { kind: 'bot', botId: parent.botId }
      )
    }
    expect(parent.depth).toBe(3)
    expect(
      await refusal(() =>
        child(
          parent,
          'too-deep',
          { kind: 'task', executor: { kind: 'bot', botId: 'b4' } },
          { kind: 'bot', botId: 'b3' }
        )
      )
    ).toBe('depth')

    const wide = openRoot('basg_wide')
    for (let index = 0; index < 6; index += 1) {
      child(wide, `research-${index}`, { kind: 'research', executor: { kind: 'native' } })
    }
    expect(
      await refusal(() =>
        child(wide, 'research-6', { kind: 'research', executor: { kind: 'native' } })
      )
    ).toBe('fanout')
    const [native] = assignments.rows.children(wide.assignmentId)
    if (native === undefined) {
      throw new Error('expected a native child')
    }
    expect(
      await refusal(() =>
        child(native, 'grandchild', { kind: 'research', executor: { kind: 'native' } })
      )
    ).toBe('depth')
  })

  it('rejects a child asking for anything broader than its parent, and every owner-only action', async () => {
    assignments.open({
      assignmentId: 'basg_narrow',
      botId: 'lead',
      title: 'Read-mostly triage',
      workstreamId: null,
      parentAssignmentId: null,
      acceptance: [],
      permittedActions: ['read', 'research', 'delegate', 'launch-worker'],
      deadlineAt: now + 60 * 60_000,
      budgetRef: 'usd-micros:5000000'
    })
    const narrow = assignments.require('basg_narrow')
    const ask = (patch: Omit<Partial<ChildInput>, 'kind' | 'executor'>) =>
      refusal(() =>
        child(narrow, `ask-${Object.keys(patch).join('-')}`, {
          kind: 'task',
          executor: REVIEWER,
          ...patch
        })
      )
    expect(await ask({ permittedActions: ['read', 'push'] })).toBe('broader-grant')
    expect(await ask({ deadlineAt: now + 2 * 60 * 60_000 })).toBe('broader-grant')
    expect(await ask({ budgetRef: 'usd-micros:5000001' })).toBe('broader-grant')
    expect(await ask({ budgetRef: 'budget-b' })).toBe('broader-grant')
    expect(
      child(narrow, 'smaller-cap', {
        kind: 'task',
        executor: SHEPHERD,
        budgetRef: 'usd-micros:1000000'
      }).budgetRef
    ).toBe('usd-micros:1000000')
    expect(
      await refusal(() =>
        child(narrow, 'native-commit', {
          kind: 'research',
          executor: { kind: 'native' },
          permittedActions: ['commit']
        })
      )
    ).toBe('broader-grant')
    // a verb or RPC caller names actions as words; owner-only ones are refused by name
    for (const action of ['merge', 'release', 'deploy']) {
      expect(await refusal(() => knownActions(['read', action]))).toBe('owner-policy')
    }
    expect(
      await refusal(() => child(narrow, 'not-mine', { kind: 'task', executor: SHEPHERD }, REVIEWER))
    ).toBe('not-yours')
    const inherited = child(narrow, 'inherits', { kind: 'task', executor: REVIEWER })
    expect(inherited).toMatchObject({
      permittedActions: ['read', 'research', 'delegate', 'launch-worker'],
      deadlineAt: now + 60 * 60_000,
      budgetRef: 'usd-micros:5000000'
    })
  })

  it('rejects a conflicting duplicate assignment ID and reopens an identical one as is', async () => {
    const first = openRoot()
    const items = bots.listItems('lead').length
    expect(
      assignments.open({
        assignmentId: 'basg_root',
        botId: 'lead',
        title: 'Fix the login loop',
        workstreamId: 'ws_triage',
        parentAssignmentId: null,
        acceptance: ['Reproduced', 'Fix independently reviewed', 'PR checks green'],
        budgetRef: 'usd-micros:50000000'
      }).itemId
    ).toBe(first.itemId)
    expect(bots.listItems('lead')).toHaveLength(items)
    expect(
      await refusal(() =>
        assignments.open({
          assignmentId: 'basg_root',
          botId: 'lead',
          title: 'Something else',
          workstreamId: null,
          parentAssignmentId: null,
          acceptance: []
        })
      )
    ).toBe('conflict')
  })
})

describe('restart, duplicates and cancellation', () => {
  it('takes each wake in once as an assignment delivery whose submission id survives a restart', async () => {
    openRoot()
    const [first, ...others] = deliveries.list('lead', ['ready'])
    expect(others).toEqual([])
    expect(first).toMatchObject({ source: 'assignment', occurrenceKey: 'assignment:basg_root:a1' })

    restart()
    await assignments.reconcile()

    const after = deliveries.list('lead', ['ready'])
    expect(after.map(({ submissionId }) => submissionId)).toEqual([first?.submissionId])
  })

  it('takes delegation back from every native item in a canceled tree before any item closes', async () => {
    const lead = openRoot()
    const research = child(lead, 'research', { kind: 'research', executor: { kind: 'native' } })
    const triage = child(lead, 'triage', { kind: 'triage', executor: { kind: 'native' } })
    child(lead, 'fix', { kind: 'implement', executor: { kind: 'worker', agent: 'claude' } })

    await assignments.cancelAssignment(OWNER, lead.assignmentId, 'Not a bug')

    expect(revocations.map((items) => items.toSorted())).toEqual([
      [`${research.itemId}:open`, `${triage.itemId}:open`].toSorted()
    ])
    expect(grantsFor(research)).toEqual([])
    // canceling again settles nothing, so nothing is revoked twice
    await assignments.cancelAssignment(OWNER, lead.assignmentId, 'Again').catch(() => [])
    expect(revocations).toHaveLength(1)
  })

  it('takes delegation back when native research finishes, and settles even if the revoke fails', async () => {
    const lead = openRoot()
    const research = child(lead, 'research', { kind: 'research', executor: { kind: 'native' } })
    revokeFails = true

    expect((await finish(research, LEAD, 'Three reports')).status).toBe('accepted')

    expect(revocations).toEqual([[`${research.itemId}:open`]])
    expect(bots.getItem(research.itemId)?.status).toBe('done')
    expect(logged).toContainEqual(
      expect.objectContaining({
        event: 'assignment-revoke-failed',
        assignmentId: research.assignmentId
      })
    )
  })

  it('says so on a canceled research item whose running turn was not proven stopped', async () => {
    const lead = openRoot()
    const stopped = child(lead, 'stopped', { kind: 'research', executor: { kind: 'native' } })
    await assignments.cancelAssignment(OWNER, stopped.assignmentId, 'Enough')
    expect(assignments.view(assignments.require(stopped.assignmentId)).blockers).toEqual([])

    stopsUnconfirmed = true
    const running = child(lead, 'running', { kind: 'research', executor: { kind: 'native' } })
    await assignments.cancelAssignment(OWNER, running.assignmentId, 'Enough')
    const view = assignments.view(assignments.require(running.assignmentId))
    expect(view).toMatchObject({ state: 'canceled', blockers: ['delegation-unconfirmed'] })
    // a late result from that turn is still refused
    expect(
      await refusal(() =>
        assignments.submitResult(LEAD, {
          assignmentId: running.assignmentId,
          resultId: 'late',
          attempt: running.attempt,
          summary: 'What the child found after the cancel'
        })
      )
    ).toBe('canceled')
    expect(logged).toContainEqual(
      expect.objectContaining({
        event: 'assignment-stop-unconfirmed',
        assignmentId: running.assignmentId
      })
    )

    // a revoke that failed outright proves nothing stopped either
    stopsUnconfirmed = false
    revokeFails = true
    const unreachable = child(lead, 'unreachable', {
      kind: 'research',
      executor: { kind: 'native' }
    })
    await assignments.cancelAssignment(OWNER, unreachable.assignmentId, 'Enough')
    expect(assignments.view(assignments.require(unreachable.assignmentId)).blockers).toEqual([
      'delegation-unconfirmed'
    ])
  })

  it('accepts one completion when the result and the completion arrive twice across a restart', async () => {
    const lead = openRoot()
    const research = child(lead, 'research', { kind: 'research', executor: { kind: 'native' } })
    const refs: BotAssignmentEvidenceRef[] = [{ kind: 'issue', ref: 'QRK-1' }]
    const result = {
      assignmentId: research.assignmentId,
      resultId: 'research-1',
      attempt: 1,
      summary: 'Three reports since Tuesday',
      refs
    }
    expect((await assignments.submitResult(LEAD, result)).status).toBe('accepted')
    restart()
    expect((await assignments.submitResult(LEAD, result)).status).toBe('duplicate')
    expect(
      await refusal(() =>
        assignments.submitResult(LEAD, { ...result, refs: [], resultId: 'research-2' })
      )
    ).toBe('competing-result')
    const at = revision(research)
    expect((await assignments.complete(LEAD, research.assignmentId, at)).status).toBe('accepted')
    restart()
    expect((await assignments.complete(LEAD, research.assignmentId, at)).status).toBe('duplicate')
    expect(
      wakesFor('lead').filter((key) => key.startsWith(`assignment:${research.assignmentId}:done`))
    ).toHaveLength(1)
    // a resent wake after the restart is the same delivery, never a second one
    const first = deliveries
      .list('lead')
      .find(({ occurrenceKey }) => occurrenceKey === 'assignment:basg_root:a1')
    if (first?.trigger == null) {
      throw new Error('expected the opening wake')
    }
    database
      .connection()
      .prepare(`UPDATE bot_assignment_wakes SET state = 'pending' WHERE occurrence_key = ?`)
      .run('assignment:basg_root:a1')
    expect(await assignments.sendWakes()).toBe(0)
    expect(wakesFor('lead').filter((key) => key === 'assignment:basg_root:a1')).toHaveLength(1)
  })

  it('recovers from a worker that exited while Quirky was closed, with a fenced new attempt', async () => {
    const lead = openRoot()
    const fix = child(lead, 'fix', {
      kind: 'implement',
      executor: { kind: 'worker', agent: 'claude' }
    })
    launchWorker('pane-1', 'session-1', fix)
    restart()
    // the session ended while Quirky was away; the first pass after launch finds out
    panes.set('pane-1', { state: 'exited', reason: 'process-exit-observed' })
    await assignments.reconcile()
    expect(assignments.rows.workers(fix.assignmentId)[0]).toMatchObject({
      state: 'disconnected',
      reason: 'process-exit-observed'
    })
    expect(assignments.view(assignments.require(fix.assignmentId)).blockers).toContain(
      'worker-disconnected'
    )
    const second = await assignments.retry(OWNER, fix.assignmentId)
    expect(second.attempt).toBe(2)
    expect(wakesFor('lead')).toContain(`assignment:${fix.assignmentId}:a2`)
    await assignments.reconcile()
    // a worker proven gone is not stopped again
    expect(stopped).toEqual([])
    launchWorker('pane-2', 'session-2', fix)
    expect(
      await refusal(() =>
        assignments.submitResult(LEAD, {
          assignmentId: fix.assignmentId,
          resultId: 'late',
          attempt: 1,
          summary: 'Old worker finished',
          commitSha: FIRST
        })
      )
    ).toBe('stale-attempt')
    expect(
      (
        await assignments.submitResult(LEAD, {
          assignmentId: fix.assignmentId,
          resultId: 'fresh',
          attempt: 2,
          summary: 'New worker finished',
          commitSha: SECOND
        })
      ).view.result?.resultId
    ).toBe('fresh')
  })

  it('keeps an unverifiable worker apart from an exited one, and pins a terminal by its PTY', async () => {
    const lead = openRoot()
    const gone = child(lead, 'gone', {
      kind: 'implement',
      executor: { kind: 'worker', agent: 'claude' }
    })
    const unsure = child(lead, 'unsure', {
      kind: 'implement',
      executor: { kind: 'worker', agent: 'codex' }
    })
    const terminal = child(lead, 'terminal', {
      kind: 'implement',
      executor: { kind: 'worker', agent: 'pi' }
    })
    launchWorker('pane-gone', 'session-gone', gone)
    launchWorker('pane-unsure', 'session-unsure', unsure)
    launchWorker('pane-term', null, terminal)
    panes.set('pane-gone', { state: 'exited', reason: 'session-gone' })
    panes.set('pane-unsure', { state: 'unverifiable', reason: 'host-too-old' })
    await assignments.reconcile()
    const blockers = (row: BotAssignmentRow) =>
      assignments.view(assignments.require(row.assignmentId)).blockers
    expect(blockers(gone)).toContain('worker-disconnected')
    expect(blockers(unsure)).toContain('worker-unverifiable')
    expect(blockers(unsure)).not.toContain('worker-disconnected')
    expect(assignments.rows.workers(terminal.assignmentId)[0]).toMatchObject({
      state: 'live',
      kind: 'terminal',
      launchHandle: 'term_pane-term',
      ptyId: 'pty-pane-term'
    })
    // a local exit event names the launch handle, never a guess at the pane
    expect(assignments.workerGone('local', { launchHandle: 'term_pane-term' })).toBe(1)
    expect(assignments.rows.workers(terminal.assignmentId)[0]?.state).toBe('disconnected')
  })

  it('stops only the canceled worker and leaves an unrelated sibling running', async () => {
    const lead = openRoot()
    const first = child(lead, 'first', {
      kind: 'implement',
      executor: { kind: 'worker', agent: 'claude' }
    })
    const second = child(lead, 'second', {
      kind: 'implement',
      executor: { kind: 'worker', agent: 'claude' }
    })
    launchWorker('pane-first', null, first)
    launchWorker('pane-second', null, second)
    await assignments.cancelAssignment(OWNER, first.assignmentId, 'Duplicate')
    await assignments.reconcile()
    expect(stopped).toEqual(['pane-first'])
    expect(assignments.rows.workers(first.assignmentId)[0]?.state).toBe('stopped')
    expect(assignments.rows.workers(second.assignmentId)[0]?.state).toBe('live')
    expect(assignments.require(second.assignmentId).state).toBe('open')
  })

  it('refuses to stop on a host that cannot prove the worker, and leaves you a blocker', async () => {
    const lead = openRoot()
    const fix = child(lead, 'fix', {
      kind: 'implement',
      executor: { kind: 'worker', agent: 'claude' }
    })
    launchWorker('pane-old-host', null, fix)
    stopReply = () => ({ state: 'refused', reason: 'host-too-old' })
    await assignments.cancelAssignment(OWNER, lead.assignmentId, 'Not a bug')
    await assignments.reconcile()
    await assignments.reconcile()
    // a refusal is final: no retry loop against a host that can't prove identity
    expect(stopped).toEqual(['pane-old-host'])
    expect(assignments.rows.workers(fix.assignmentId)[0]).toMatchObject({
      state: 'stop-failed',
      reason: 'host-too-old'
    })
    expect(assignments.view(assignments.require(fix.assignmentId)).blockers).toEqual([
      'worker-stop-needed'
    ])
  })

  it('lets a retry that reuses the same session take it over, without the old attempt competing', async () => {
    const lead = openRoot()
    const fix = child(lead, 'fix', {
      kind: 'implement',
      executor: { kind: 'worker', agent: 'claude' }
    })
    launchWorker('pane-shared', 'session-shared', fix)
    await assignments.retry(OWNER, fix.assignmentId)
    // the new attempt's launch lands in the same session before the stop pass runs
    launchWorker('pane-shared', 'session-shared', fix)
    await assignments.reconcile()
    expect(stopped).toEqual([])
    const links = assignments.rows.workers(fix.assignmentId)
    expect(links.map(({ attempt, state }) => [attempt, state])).toEqual([
      [1, 'stopped'],
      [2, 'live']
    ])
    expect(
      await refusal(() =>
        assignments.submitResult(LEAD, {
          assignmentId: fix.assignmentId,
          resultId: 'attempt-1',
          attempt: 1,
          summary: 'Stale',
          commitSha: FIRST
        })
      )
    ).toBe('stale-attempt')
  })

  it('reads and stops a worker only through the host’s claim, and gives up when it is refused', async () => {
    const lead = openRoot()
    const pending = child(lead, 'pending', {
      kind: 'implement',
      executor: { kind: 'worker', agent: 'claude' }
    })
    const refused = child(lead, 'refused', {
      kind: 'implement',
      executor: { kind: 'worker', agent: 'codex' }
    })
    launchWorker('pane-pending', 'session-pending', pending)
    launchWorker('pane-refused', 'session-refused', refused)
    claimReply = (link) =>
      link.paneKey === 'pane-pending'
        ? { refused: 'not-launched-by-caller' }
        : { refused: 'claimed-elsewhere' }
    await assignments.reconcile()
    // the host hadn't recorded the launch yet: asked again next pass, still unread and unstopped
    expect(assignments.rows.workers(pending.assignmentId)[0]).toMatchObject({
      state: 'live',
      claimToken: null
    })
    expect(assignments.rows.workers(refused.assignmentId)[0]).toMatchObject({
      state: 'unverifiable',
      reason: 'claim-claimed-elsewhere'
    })
    now += 11 * 60_000
    await assignments.reconcile()
    expect(assignments.rows.workers(pending.assignmentId)[0]).toMatchObject({
      state: 'unverifiable',
      reason: 'claim-not-launched-by-caller'
    })
    // a refused claim never turns into a stop: cancelling leaves a blocker for you instead
    await assignments.cancelAssignment(OWNER, refused.assignmentId, 'Not needed')
    await assignments.reconcile()
    expect(stopped).toEqual([])
    expect(assignments.view(assignments.require(refused.assignmentId)).blockers).toEqual([
      'worker-stop-needed'
    ])
  })

  it('cancels a tree durably: no new children, wakes withdrawn, workers stopped even after a restart', async () => {
    const lead = openRoot()
    const fix = child(lead, 'fix', {
      kind: 'implement',
      executor: { kind: 'worker', agent: 'claude' }
    })
    const review = child(lead, 'review', {
      kind: 'review',
      executor: REVIEWER,
      reviewOf: fix.assignmentId
    })
    launchWorker('pane-fix', 'session-fix', fix)
    stopReply = () => {
      throw new Error('host-unreachable')
    }
    const canceled = await assignments.cancelAssignment(OWNER, lead.assignmentId, 'Not a bug')
    expect(canceled.map(({ assignmentId }) => assignmentId).sort()).toEqual(
      [lead.assignmentId, fix.assignmentId, review.assignmentId].sort()
    )
    expect(deliveries.list('reviewer', ['cancelled']).map(({ reason }) => reason)).toEqual([
      'assignment-canceled'
    ])
    expect(bots.getItem(review.itemId)?.status).toBe('canceled')
    expect(await refusal(() => child(lead, 'after', { kind: 'task', executor: SHEPHERD }))).toBe(
      'canceled'
    )
    expect(
      await refusal(() => child(fix, 'after', { kind: 'research', executor: { kind: 'native' } }))
    ).toBe('canceled')
    await assignments.reconcile()
    expect(assignments.rows.workers(fix.assignmentId)[0]?.state).toBe('stopping')
    restart()
    stopReply = () => ({ state: 'stopped' })
    await assignments.reconcile()
    expect(stopped).toEqual(['pane-fix', 'pane-fix'])
    expect(assignments.rows.workers(fix.assignmentId)[0]?.state).toBe('stopped')
    // a worker that only reports its launch after the cancellation is stopped, not adopted
    launchWorker('pane-late', 'session-late', fix)
    await assignments.reconcile()
    expect(stopped).toContain('pane-late')
  })

  it('grants native research delegation only while its whole lineage is open, funded and on time', async () => {
    assignments.open({
      assignmentId: 'basg_funded',
      botId: 'lead',
      title: 'Find related reports',
      workstreamId: null,
      parentAssignmentId: null,
      acceptance: [],
      deadlineAt: now + 60 * 60_000,
      budgetRef: 'usd-micros:1000000'
    })
    const parent = assignments.require('basg_funded')
    const research = child(parent, 'research', { kind: 'research', executor: { kind: 'native' } })
    expect(grantsFor(research)).toHaveLength(1)
    // another bot's chat on the same item gets nothing
    expect(grantsFor(research, 'reviewer')).toEqual([])
    now += 2 * 60 * 60_000
    expect(grantsFor(research)).toEqual([])
    now -= 2 * 60 * 60_000
    await assignments.cancelAssignment(OWNER, parent.assignmentId, 'Enough')
    expect(grantsFor(research)).toEqual([])

    assignments.open({
      assignmentId: 'basg_unfunded',
      botId: 'lead',
      title: 'No cap',
      workstreamId: null,
      parentAssignmentId: null,
      acceptance: []
    })
    const unfunded = child(assignments.require('basg_unfunded'), 'research', {
      kind: 'research',
      executor: { kind: 'native' }
    })
    expect(grantsFor(unfunded)).toEqual([])
  })

  it('cancels an assignment that ran past its deadline on the next pass', async () => {
    assignments.open({
      assignmentId: 'basg_deadline',
      botId: 'lead',
      title: 'Answer before standup',
      workstreamId: null,
      parentAssignmentId: null,
      acceptance: [],
      deadlineAt: now + 60_000
    })
    now += 2 * 60_000
    await assignments.reconcile()
    expect(assignments.require('basg_deadline')).toMatchObject({
      state: 'canceled',
      cancelReason: 'deadline passed'
    })
  })
})
