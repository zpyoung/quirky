import { memoryStore } from './issues-fixtures'
import { describe, expect, it, vi } from 'vitest'
import { IssuesError } from './issues-error'
import type { IssueActor } from './issue-types'
import type { ProjectCatalog } from './projects'
import { IssueStore, type IssueWriteOrigin } from './issue-store'
import {
  agentActor,
  fixtureCatalog,
  fixtureProject,
  fixtureWorktree,
  HUMAN,
  QUIRKY_KEY,
  QUIRKY_TARGET,
  UNKNOWN_AGENT
} from './issues-fixtures'
import { IssuesService } from './issues-service'
import { addComment, updateIssue } from './issues-update'
import { insertIssueRow, touchIssueRow } from './issues-writes'

const DAY = 86_400_000
const MOBILE_TARGET = { workspace: 'repo-mobile::/work/mobile' }

function setup(initial: ProjectCatalog = fixtureCatalog()) {
  let clock = 1_800_000_000_000
  let catalog = initial
  const store = new IssueStore(memoryStore(), () => {})
  const service = new IssuesService({
    db: store,
    approved: () =>
      new Set([
        ...catalog.projects.map((p) => `project:${p.id}`),
        ...catalog.folders.map((f) => `folder:${f.id}`)
      ]),
    catalog: () => catalog,
    now: () => clock
  })
  return {
    service,
    store,
    advance: (ms: number) => {
      clock += ms
    },
    setCatalog: (next: ProjectCatalog) => {
      catalog = next
    }
  }
}

async function file(
  service: IssuesService,
  title: string,
  actor: IssueActor = HUMAN,
  extra: { status?: 'backlog' | 'todo'; priority?: 'urgent' | 'medium' | 'low' } = {}
) {
  const result = await service.create(
    { target: QUIRKY_TARGET, kind: 'task', title, ...extra },
    actor
  )
  if (result.kind !== 'created') {
    throw new Error('expected the issue to be created')
  }
  return result.issue
}

async function rejection(promise: Promise<unknown>): Promise<IssuesError> {
  try {
    await promise
  } catch (error) {
    if (error instanceof IssuesError) {
      return error
    }
    throw error
  }
  throw new Error('expected the call to reject')
}

describe('create', () => {
  it('files an agent bug in triage with attribution and a hint when the bug lacks a location', async () => {
    const { service } = setup()
    const actor = agentActor()
    const result = await service.create(
      {
        target: QUIRKY_TARGET,
        kind: 'bug',
        title: 'Reattach quarantine armed on 1 of 4 PTY-swap paths'
      },
      actor
    )
    if (result.kind !== 'created') {
      throw new Error('expected created')
    }
    expect(result.issue).toMatchObject({
      id: 'QRK-1',
      status: 'triage',
      filedBy: actor,
      priority: 'none'
    })
    expect(result.hint).toBe('Bugs with a location and description are easier to act on.')
  })

  it('starts human filings in backlog, honoring todo, and reports similar issues without blocking', async () => {
    const { service } = setup()
    await file(service, 'Remote install lock flake')
    const second = await service.create(
      { target: QUIRKY_TARGET, kind: 'bug', title: 'Remote install lock flakes', status: 'todo' },
      HUMAN
    )
    if (second.kind !== 'created') {
      throw new Error('expected created')
    }
    expect(second.issue.status).toBe('todo')
    expect(second.similar.map((issue) => issue.id)).toEqual(['QRK-1'])
  })

  it('returns closed matches as possible regressions and saves nothing', async () => {
    const { service, advance } = setup()
    const original = await file(service, 'Remote install lock flake')
    await service.update({ id: original.id, status: 'done' }, HUMAN)
    advance(9 * DAY)
    const result = await service.create(
      { target: QUIRKY_TARGET, kind: 'bug', title: 'Remote install lock flakes on first pair' },
      agentActor('codex')
    )
    expect(result).toMatchObject({
      kind: 'duplicates',
      matches: [{ issue: { id: original.id }, possibleRegression: true }]
    })
    expect((await service.list({ target: QUIRKY_TARGET })).issues).toHaveLength(1)
  })

  it('previews a completed pinning request without filing or blocking a human', async () => {
    const { service, advance, store } = setup()
    const title = 'Pin a change so it stays at the top of the digest'
    const original = await file(service, 'Pin a digest item so it stays on top')
    await service.update({ id: original.id, status: 'done' }, HUMAN)
    advance(DAY)
    const revision = store.revision()
    const preview = await service.similar({ target: QUIRKY_TARGET, title })
    expect(preview.matches).toMatchObject([
      {
        issue: { id: original.id, title: 'Pin a digest item so it stays on top', status: 'done' },
        possibleRegression: true
      }
    ])
    expect(store.revision()).toBe(revision)
    expect((await service.list({ target: QUIRKY_TARGET })).issues).toHaveLength(1)
    expect((await service.similar({ target: MOBILE_TARGET, title })).matches).toEqual([])
    const distinct = await service.create({ target: QUIRKY_TARGET, title, kind: 'task' }, HUMAN)
    expect(distinct).toMatchObject({ kind: 'created', issue: { id: 'QRK-2', status: 'backlog' } })
  })

  it('relates an agent filing to every match when it asserts notDuplicate', async () => {
    const { service } = setup()
    const original = await file(service, 'Remote install lock flake')
    const result = await service.create(
      {
        target: QUIRKY_TARGET,
        kind: 'bug',
        title: 'Remote install lock flakes on first pair',
        notDuplicate: true
      },
      agentActor()
    )
    if (result.kind !== 'created') {
      throw new Error('expected created')
    }
    expect(result.issue.status).toBe('triage')
    expect(result.issue.relations).toEqual([
      { kind: 'related', otherId: original.id, direction: 'out' }
    ])
  })

  it('measures the 30-day closed window from the close, not from later edits', async () => {
    const { service, advance } = setup()
    const original = await file(service, 'Remote install lock flake')
    await service.update({ id: original.id, status: 'done' }, HUMAN)
    advance(31 * DAY)
    await service.update({ id: original.id, description: 'edited after closing' }, HUMAN)
    const result = await service.create(
      { target: QUIRKY_TARGET, kind: 'bug', title: 'Remote install lock flake' },
      UNKNOWN_AGENT
    )
    expect(result.kind).toBe('created')
  })

  it('ignores issues that closed more than 30 days ago', async () => {
    const { service, advance } = setup()
    const original = await file(service, 'Remote install lock flake')
    await service.update({ id: original.id, status: 'done' }, HUMAN)
    advance(31 * DAY)
    const result = await service.create(
      { target: QUIRKY_TARGET, kind: 'bug', title: 'Remote install lock flake' },
      UNKNOWN_AGENT
    )
    expect(result.kind).toBe('created')
  })

  it('rejects a group target because filing needs one project', async () => {
    const { service } = setup()
    const error = await rejection(
      service.create({ target: { group: 'g-platform' }, kind: 'task', title: 'x' }, HUMAN)
    )
    expect(error).toMatchObject({
      code: 'invalid_argument',
      message: 'Pick a project in this group'
    })
  })
})

describe('status rules', () => {
  it('requires a reason to cancel and clears it on any other status', async () => {
    const { service } = setup()
    const issue = await file(service, 'Evaluate handoffs')
    expect(
      (await rejection(service.update({ id: issue.id, status: 'canceled' }, HUMAN))).code
    ).toBe('invalid_argument')
    const canceled = await service.update(
      { id: issue.id, status: 'canceled', cancelReason: 'already_fixed' },
      HUMAN
    )
    expect(canceled.issue.cancelReason).toBe('already_fixed')
    const reopened = await service.update({ id: issue.id, status: 'todo' }, HUMAN)
    expect(reopened.issue.cancelReason).toBeNull()
  })

  it('never moves an edited issue back to triage and clears workedBy when it closes', async () => {
    const { service } = setup()
    const created = await service.create(
      { target: QUIRKY_TARGET, kind: 'task', title: 'Agent filing' },
      agentActor()
    )
    if (created.kind !== 'created') {
      throw new Error('expected created')
    }
    await service.update({ id: created.issue.id, status: 'backlog' }, HUMAN)
    const edited = await service.update(
      { id: created.issue.id, title: 'Renamed filing' },
      agentActor()
    )
    expect(edited.issue.status).toBe('backlog')
    const started = await service.startWork(
      {
        id: created.issue.id,
        agent: 'claude',
        session: { terminalHandle: 't1' },
        sessionLabel: 'Claude'
      },
      HUMAN
    )
    expect(started.issue.workedBy).not.toBeNull()
    const done = await service.update({ id: created.issue.id, status: 'done' }, HUMAN)
    expect(done.issue.workedBy).toBeNull()
  })

  it('throws conflict with the current record when ifRevision is stale', async () => {
    const { service } = setup()
    const issue = await file(service, 'Edited twice')
    await service.update({ id: issue.id, description: 'first', ifRevision: issue.revision }, HUMAN)
    const error = await rejection(
      service.update(
        { id: issue.id, description: 'second', ifRevision: issue.revision },
        agentActor()
      )
    )
    expect(error.code).toBe('conflict')
    expect(error.details?.current).toMatchObject({ description: 'first' })
  })

  it('refuses to start work on an issue that changed since ifRevision was read', async () => {
    const { service } = setup()
    const issue = await file(service, 'Completed meanwhile')
    await service.update({ id: issue.id, status: 'done' }, HUMAN)
    const error = await rejection(
      service.startWork(
        {
          id: issue.id,
          ifRevision: issue.revision,
          agent: 'claude',
          session: { terminalHandle: 't1' },
          sessionLabel: 'Claude'
        },
        HUMAN
      )
    )
    expect(error.code).toBe('conflict')
    expect(error.details?.current).toMatchObject({ status: 'done' })
  })
})

describe('relations', () => {
  it('cancels the source as a duplicate and keeps it canceled when the relation is removed', async () => {
    const { service } = setup()
    const original = await file(service, 'Original problem')
    const copy = await file(service, 'Something else entirely')
    const related = await service.relate(
      { id: copy.id, relation: 'duplicate_of', otherId: original.id },
      HUMAN
    )
    expect(related.issue).toMatchObject({ status: 'canceled', cancelReason: 'duplicate' })
    const detail = await service.get({ id: copy.id })
    expect(detail.activity.filter((row) => row.type === 'relation')).toHaveLength(1)
    expect(detail.activity.filter((row) => row.type === 'status')).toHaveLength(1)
    const removed = await service.relate(
      { id: copy.id, relation: 'duplicate_of', otherId: original.id, remove: true },
      HUMAN
    )
    expect(removed.issue.status).toBe('canceled')
    expect(removed.issue.relations).toEqual([])
  })

  it('rejects relations across projects', async () => {
    const { service } = setup()
    const quirky = await file(service, 'In quirky')
    const mobile = await service.create(
      { target: MOBILE_TARGET, kind: 'task', title: 'In mobile' },
      HUMAN
    )
    if (mobile.kind !== 'created') {
      throw new Error('expected created')
    }
    const error = await rejection(
      service.relate({ id: quirky.id, relation: 'related', otherId: mobile.issue.id }, HUMAN)
    )
    expect(error.code).toBe('not_found')
  })
})

describe('claim', () => {
  it('hands each ready issue to one claimer and skips blocked ones', async () => {
    const { service } = setup()
    const blocker = await file(service, 'Blocking work')
    const blocked = await file(service, 'Urgent but blocked', HUMAN, {
      status: 'todo',
      priority: 'urgent'
    })
    const medium = await file(service, 'Medium ready item', HUMAN, {
      status: 'todo',
      priority: 'medium'
    })
    const low = await file(service, 'Low ready item', HUMAN, { status: 'todo', priority: 'low' })
    await service.relate({ id: blocker.id, relation: 'blocks', otherId: blocked.id }, HUMAN)

    const [first, second] = await Promise.all([
      service.claim({ target: QUIRKY_TARGET }, agentActor('claude', 'a')),
      service.claim({ target: QUIRKY_TARGET }, agentActor('codex', 'b'))
    ])
    expect([first.issue?.id, second.issue?.id].sort()).toEqual([medium.id, low.id].sort())
    expect(first.issue).toMatchObject({ status: 'in_progress' })
    expect(first.issue?.linkedWork[0]).toMatchObject({ kind: 'session' })
    const third = await service.claim({ target: QUIRKY_TARGET }, agentActor('claude', 'c'))
    expect(third.issue).toBeNull()
  })
})

describe('triage', () => {
  it('surfaces stale backlog issues, counts them, and lets Keep restart the clock', async () => {
    const { service, advance } = setup()
    const issue = await file(service, 'Old idea')
    advance(94 * DAY)
    const before = await service.triage({ target: QUIRKY_TARGET })
    expect(before.items).toMatchObject([{ issue: { id: issue.id }, stale: true }])
    expect((await service.summary({ target: QUIRKY_TARGET })).perProject[0].triageCount).toBe(1)
    const kept = await service.update({ id: issue.id, keep: true }, HUMAN)
    expect(kept.issue.status).toBe('backlog')
    expect((await service.triage({ target: QUIRKY_TARGET })).items).toEqual([])
  })

  it('lists agent closes in changedByAgents without counting them, and undo restores the status', async () => {
    const { service } = setup()
    const issue = await file(service, 'Todo item', HUMAN, { status: 'todo' })
    await service.update(
      { id: issue.id, status: 'canceled', cancelReason: 'already_fixed' },
      agentActor()
    )
    const triage = await service.triage({ target: QUIRKY_TARGET })
    expect(triage.changedByAgents).toHaveLength(1)
    expect((await service.summary({ target: QUIRKY_TARGET })).perProject[0].triageCount).toBe(0)

    const restored = await service.undo(
      { activityId: triage.changedByAgents[0].activity.id },
      HUMAN
    )
    expect(restored.issue.status).toBe('todo')
    expect((await service.triage({ target: QUIRKY_TARGET })).changedByAgents).toEqual([])
    const detail = await service.get({ id: issue.id })
    expect(detail.activity.map((row) => row.type)).toEqual(['created', 'status', 'undo'])
  })

  it('hides changedByAgents entries once the project is marked seen', async () => {
    const { service, advance } = setup()
    const issue = await file(service, 'Todo item', HUMAN, { status: 'todo' })
    await service.update({ id: issue.id, status: 'done' }, agentActor())
    advance(1000)
    await service.markTriageSeen({ target: QUIRKY_TARGET })
    expect((await service.triage({ target: QUIRKY_TARGET })).changedByAgents).toEqual([])
  })

  it('refuses to undo a status change that a later change superseded', async () => {
    const { service } = setup()
    const issue = await file(service, 'Todo item', HUMAN, { status: 'todo' })
    await service.update({ id: issue.id, status: 'done' }, agentActor())
    await service.update({ id: issue.id, status: 'in_progress' }, HUMAN)
    const { activity } = await service.get({ id: issue.id })
    const closing = activity.find((row) => row.type === 'status' && row.to?.status === 'done')
    const error = await rejection(service.undo({ activityId: closing?.id ?? '' }, HUMAN))
    expect(error.code).toBe('conflict')
  })
})

describe('undo and changedByAgents edge cases', () => {
  it('refuses to undo when later changes cycled back to the same status', async () => {
    const { service } = setup()
    const issue = await file(service, 'Todo item', HUMAN, { status: 'todo' })
    await service.update({ id: issue.id, status: 'done' }, agentActor())
    await service.update({ id: issue.id, status: 'in_progress' }, HUMAN)
    await service.update({ id: issue.id, status: 'done' }, HUMAN)
    const { activity } = await service.get({ id: issue.id })
    const agentClose = activity.find((row) => row.type === 'status' && row.to?.status === 'done')
    const error = await rejection(service.undo({ activityId: agentClose?.id ?? '' }, HUMAN))
    expect(error.code).toBe('conflict')
  })

  it('refuses to undo an old move after the issue was undone and then claimed', async () => {
    const { service } = setup()
    const issue = await file(service, 'Todo item', HUMAN, { status: 'todo' })
    await service.update({ id: issue.id, status: 'in_progress' }, agentActor())
    const { activity } = await service.get({ id: issue.id })
    const move = activity.find((row) => row.type === 'status')
    await service.undo({ activityId: move?.id ?? '' }, HUMAN)
    await service.claim({ target: QUIRKY_TARGET }, agentActor('codex', 'b'))
    const error = await rejection(service.undo({ activityId: move?.id ?? '' }, HUMAN))
    expect(error.code).toBe('conflict')
    expect((await service.get({ id: issue.id })).issue.status).toBe('in_progress')
  })

  it('keeps an older agent change visible when newer human changes exceed the row limit', async () => {
    const { service } = setup()
    const agentIssue = await file(service, 'Agent closes this', HUMAN, { status: 'todo' })
    await service.update({ id: agentIssue.id, status: 'done' }, agentActor())
    const humanIssue = await file(service, 'Human churns this', HUMAN, { status: 'todo' })
    for (let i = 0; i < 51; i++) {
      await service.update(
        { id: humanIssue.id, status: i % 2 === 0 ? 'in_progress' : 'todo' },
        HUMAN
      )
    }
    const { changedByAgents } = await service.triage({ target: QUIRKY_TARGET })
    expect(changedByAgents.map((item) => item.issue.id)).toEqual([agentIssue.id])
  })
})

describe('prefixes and project keys', () => {
  it('keeps prefixes unique, rejects taken and reserved ones, and keeps old ids resolving after a rename', async () => {
    const { service } = setup()
    const first = await file(service, 'First')
    const mobile = await service.create(
      { target: MOBILE_TARGET, kind: 'task', title: 'Mobile' },
      HUMAN
    )
    if (mobile.kind !== 'created') {
      throw new Error('expected created')
    }
    expect([first.id, mobile.issue.id]).toEqual(['QRK-1', 'QRK2-1'])

    expect(
      (
        await rejection(
          service.setSettings({ projectKey: 'project:p-mobile', prefix: 'QRK' }, HUMAN)
        )
      ).code
    ).toBe('conflict')
    expect(
      (await rejection(service.setSettings({ projectKey: QUIRKY_KEY, prefix: 'BUG' }, HUMAN))).code
    ).toBe('invalid_argument')

    await service.setSettings({ projectKey: QUIRKY_KEY, prefix: 'QK' }, HUMAN)
    const renamed = await service.get({ id: 'QRK-1' })
    expect(renamed.issue).toMatchObject({ id: 'QK-1', aliases: ['QRK-1'] })
  })

  it('remaps rows to the live project that holds the same source repos', async () => {
    const { service, setCatalog } = setup()
    const issue = await file(service, 'Survives identity change')
    const next = fixtureCatalog()
    next.projects = [
      fixtureProject('p-quirky-v2', 'quirky', ['repo-quirky']),
      ...next.projects.slice(1)
    ]
    next.worktrees = [
      fixtureWorktree('repo-quirky::/work/quirky', 'repo-quirky', 'p-quirky-v2'),
      ...next.worktrees.slice(1)
    ]
    setCatalog(next)
    const list = await service.list({ target: QUIRKY_TARGET })
    expect(list.projectKeys).toEqual(['project:p-quirky-v2'])
    expect(list.issues.map((item) => item.id)).toEqual([issue.id])
    const viaOldKey = await service.list({ target: { project: QUIRKY_KEY } })
    expect(viaOldKey.issues).toHaveLength(1)
  })

  it('keeps labels and views created before any issue after identity succession', async () => {
    const { service, setCatalog } = setup()
    await service.setLabel({ target: QUIRKY_TARGET, name: 'early', color: 'red' })
    await service.saveView({
      target: QUIRKY_TARGET,
      name: 'Early view',
      filter: {}
    })
    const next = fixtureCatalog()
    next.projects = [
      fixtureProject('p-quirky-v2', 'quirky', ['repo-quirky']),
      ...next.projects.slice(1)
    ]
    next.worktrees = [
      fixtureWorktree('repo-quirky::/work/quirky', 'repo-quirky', 'p-quirky-v2'),
      ...next.worktrees.slice(1)
    ]
    setCatalog(next)
    expect((await service.listLabels({ target: QUIRKY_TARGET })).map((l) => l.name)).toEqual([
      'early'
    ])
    expect((await service.listViews({ target: QUIRKY_TARGET })).map((v) => v.name)).toEqual([
      'Early view'
    ])
  })

  it('retries identity sync after a transient write failure', async () => {
    const { service, store, setCatalog } = setup()
    const issue = await file(service, 'Survives identity change')
    const next = fixtureCatalog()
    next.projects = [
      fixtureProject('p-quirky-v2', 'quirky', ['repo-quirky']),
      ...next.projects.slice(1)
    ]
    next.worktrees = [
      fixtureWorktree('repo-quirky::/work/quirky', 'repo-quirky', 'p-quirky-v2'),
      ...next.worktrees.slice(1)
    ]
    setCatalog(next)
    vi.spyOn(store, 'write').mockImplementationOnce(() => {
      throw new Error('disk busy')
    })
    await expect(service.list({ target: QUIRKY_TARGET })).rejects.toThrow('disk busy')
    const list = await service.list({ target: QUIRKY_TARGET })
    expect(list.projectKeys).toEqual(['project:p-quirky-v2'])
    expect(list.issues.map((item) => item.id)).toEqual([issue.id])
  })

  it('expands a group target to every project inside it', async () => {
    const { service } = setup()
    await file(service, 'In quirky')
    await service.create({ target: MOBILE_TARGET, kind: 'task', title: 'In mobile' }, HUMAN)
    const keys = await service.resolveProjectKeys({ group: 'platform' })
    expect(keys.sort()).toEqual(['project:p-mobile', 'project:p-quirky'])
    expect((await service.list({ target: { group: 'platform' } })).issues).toHaveLength(2)
  })
})

describe('start work, labels and decisions', () => {
  it('starts work with the worktree and session linked and one claim row', async () => {
    const { service } = setup()
    const issue = await file(service, 'Evaluate focused handoffs', HUMAN, { status: 'todo' })
    const result = await service.startWork(
      {
        id: issue.id,
        agent: 'claude',
        session: { agentSessionId: 's1', terminalHandle: 't1' },
        sessionLabel: 'Claude Code',
        worktree: { worktreeId: 'wt-1', name: 'qrk-1-handoffs', branch: 'qrk-1-handoffs' }
      },
      HUMAN
    )
    expect(result.issue).toMatchObject({
      status: 'in_progress',
      workedBy: { kind: 'agent', tool: 'claude' }
    })
    expect(result.issue.linkedWork.map((work) => work.kind)).toEqual(['worktree', 'session'])
    const { activity } = await service.get({ id: issue.id })
    expect(activity.filter((row) => row.type === 'claim')).toHaveLength(1)
  })

  it('adds unknown labels to the catalog once, case-insensitively, with a stable color', async () => {
    const { service } = setup()
    await service.create(
      { target: QUIRKY_TARGET, kind: 'task', title: 'Labeled', labels: ['Flaky', 'flaky', ' ui '] },
      HUMAN
    )
    const labels = await service.listLabels({ target: QUIRKY_TARGET })
    expect(labels.map((label) => label.name)).toEqual(['Flaky', 'ui'])
    const recolored = await service.setLabel({ target: QUIRKY_TARGET, name: 'FLAKY', color: 'red' })
    expect(recolored).toEqual({ name: 'Flaky', color: 'red' })
  })

  it('validates supersededBy and defaults new decisions to proposed', async () => {
    const { service } = setup()
    const first = await service.createDecision(
      { target: QUIRKY_TARGET, title: 'Use SQLite' },
      HUMAN
    )
    expect(first.decision).toMatchObject({ id: 'QRK-D1', status: 'proposed' })
    expect(
      (
        await rejection(
          service.updateDecision({ id: first.decision.id, status: 'superseded' }, HUMAN)
        )
      ).code
    ).toBe('invalid_argument')
    const second = await service.createDecision(
      { target: QUIRKY_TARGET, title: 'Use Postgres' },
      HUMAN
    )
    const superseded = await service.updateDecision(
      { id: first.decision.id, status: 'superseded', supersededBy: second.decision.id },
      HUMAN
    )
    expect(superseded.decision).toMatchObject({ status: 'superseded', supersededBy: 'QRK-D2' })
  })
})

describe('store availability and change events', () => {
  it('fires onChange once per committed mutation with the new revision', async () => {
    const { service } = setup()
    const events: { projectKeys: string[]; revision: number }[] = []
    service.onChange((event) => events.push(event))
    const issue = await file(service, 'Watched')
    await service.comment({ id: issue.id, body: 'noted' }, HUMAN)
    await service.get({ id: issue.id })
    expect(events.map((event) => event.projectKeys)).toEqual([[QUIRKY_KEY], [QUIRKY_KEY]])
    expect(events[1].revision).toBeGreaterThan(events[0].revision)
  })

  it('throws unavailable from every method when the store cannot open', async () => {
    const store = new IssueStore(memoryStore(), () => {})
    store.close()
    const service = new IssuesService({
      db: store,
      approved: () => new Set(['project:p-quirky']),
      catalog: () => fixtureCatalog()
    })
    expect((await rejection(service.list({ target: QUIRKY_TARGET }))).code).toBe('unavailable')
    expect(
      (await rejection(service.create({ target: QUIRKY_TARGET, kind: 'task', title: 'x' }, HUMAN)))
        .code
    ).toBe('unavailable')
  })
})

const WORKFLOW_ORIGIN: Extract<IssueWriteOrigin, { kind: 'workflow' }> = {
  kind: 'workflow',
  runId: 'wfr_1',
  stepId: 's1',
  lineage: { runId: 'wfr_1', stepId: 's1', depth: 1 }
}

function issueTimes(store: IssueStore, uid: string) {
  const row = store
    .connection()
    .prepare(
      'SELECT last_touched_at, last_external_touch_at, status_changed_at FROM issues WHERE uid = ?'
    )
    .get(uid)
  if (!row) {
    throw new Error(`issue ${uid} is missing`)
  }
  return {
    lastTouchedAt: Number(row.last_touched_at),
    lastExternalTouchAt: Number(row.last_external_touch_at),
    statusChangedAt: Number(row.status_changed_at)
  }
}

describe('workflow facts', () => {
  it('does not move the outside-touch time for the engine, but still moves the status time', async () => {
    const { service, store, advance } = setup()
    const issue = await file(service, 'Engine touched')
    const filedAt = issue.createdAt
    advance(5 * DAY)
    const current = (await service.get({ id: issue.id })).issue
    service.writeForWorkflow(WORKFLOW_ORIGIN, (scope) => {
      addComment(scope, current, 'Draft PR is up', HUMAN)
      touchIssueRow(scope, current)
      updateIssue(scope, current, { id: current.id, priority: 'high' }, HUMAN)
    })
    expect(issueTimes(store, issue.uid)).toEqual({
      lastTouchedAt: filedAt + 5 * DAY,
      lastExternalTouchAt: filedAt,
      statusChangedAt: filedAt
    })

    advance(DAY)
    await service.comment({ id: issue.id, body: 'A person looked' }, HUMAN)
    expect(issueTimes(store, issue.uid).lastExternalTouchAt).toBe(filedAt + 6 * DAY)

    advance(DAY)
    const later = (await service.get({ id: issue.id })).issue
    service.writeForWorkflow(WORKFLOW_ORIGIN, (scope) => {
      updateIssue(scope, later, { id: later.id, status: 'todo' }, HUMAN)
    })
    expect(issueTimes(store, issue.uid)).toMatchObject({
      lastExternalTouchAt: filedAt + 6 * DAY,
      statusChangedAt: filedAt + 7 * DAY
    })
  })

  it('records the lineage of an issue the engine files, at insert', async () => {
    const { service, store } = setup()
    await file(service, 'Anchor so the project exists')
    const { value: uid } = service.writeForWorkflow(WORKFLOW_ORIGIN, (scope) =>
      insertIssueRow(scope, {
        projectKey: QUIRKY_KEY,
        number: 99,
        kind: 'task',
        title: 'Filed by a run',
        description: '',
        status: 'triage',
        cancelReason: null,
        priority: 'none',
        location: null,
        filedBy: UNKNOWN_AGENT,
        labels: []
      })
    )
    const row = store
      .connection()
      .prepare(
        'SELECT automation_depth, automation_origin_run_id, automation_origin_step_id FROM issues WHERE uid = ?'
      )
      .get(uid)
    expect(row).toMatchObject({
      automation_depth: 1,
      automation_origin_run_id: 'wfr_1',
      automation_origin_step_id: 's1'
    })
  })

  it('moves workflow rows with their project when the project key changes', async () => {
    const { service, store, setCatalog } = setup()
    await file(service, 'Survives identity change')
    const db = store.connection()
    db.prepare(
      'INSERT INTO workflows (uid, project_key, slug, position, created_at, updated_at) VALUES (?, ?, ?, 1, 1, 1)'
    ).run('wf-1', QUIRKY_KEY, 'hot-bugs')
    db.prepare(
      `INSERT INTO workflow_runs (id, workflow_uid, workflow_rev, project_key, issue_uid, origin,
         claiming, state, started_by_json, created_at, updated_at)
       VALUES ('wfr_1', 'wf-1', 1, ?, 'issue-1', 'automatic', 1, 'done', '{"kind":"human"}', 1, 1)`
    ).run(QUIRKY_KEY)
    db.prepare(
      `INSERT INTO workflow_events (project_key, at, kind, actor_json, summary)
       VALUES (?, 1, 'matched', '{"kind":"human"}', 'Workflow Hot bugs matched')`
    ).run(QUIRKY_KEY)

    const next = fixtureCatalog()
    next.projects = [
      fixtureProject('p-quirky-v2', 'quirky', ['repo-quirky']),
      ...next.projects.slice(1)
    ]
    next.worktrees = [
      fixtureWorktree('repo-quirky::/work/quirky', 'repo-quirky', 'p-quirky-v2'),
      ...next.worktrees.slice(1)
    ]
    setCatalog(next)
    await service.list({ target: QUIRKY_TARGET })

    for (const table of ['workflows', 'workflow_runs', 'workflow_events']) {
      const keys = db
        .prepare(`SELECT DISTINCT project_key FROM ${table}`)
        .all()
        .map((row) => String(row.project_key))
      expect(keys).toEqual(['project:p-quirky-v2'])
    }
  })
})
