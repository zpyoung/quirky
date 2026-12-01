import { describe, expect, it } from 'vitest'
import type { IssueRecord } from '../../shared/issues/issue-types'
import { LedgerError, type LedgerRequest } from '../../shared/ledger'
import { IssueStore } from './issue-store'
import { fixtureCatalog, HUMAN, QUIRKY_KEY, QUIRKY_TARGET, UNKNOWN_AGENT } from './issues-fixtures'
import { IssuesService } from './issues-service'
import {
  isTranslatedLedgerOperation,
  LedgerTranslationFallbackError,
  translateLedgerRequest
} from './ledger-translation'

const TARGET = { workspaceId: QUIRKY_TARGET.workspace }

function setup() {
  const service = new IssuesService({
    db: new IssueStore({ profileDirectory: ':memory:' }),
    catalog: () => fixtureCatalog()
  })
  const run = (request: LedgerRequest, actor = UNKNOWN_AGENT) =>
    translateLedgerRequest(request, actor, service, { catalog: () => fixtureCatalog() })
  return { service, run }
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error('expected the call to reject')
}

describe('translateLedgerRequest', () => {
  it('files an old deferred entry as a triage task with a Why deferred paragraph', async () => {
    const { run, service } = setup()
    const response = await run({
      operation: 'file',
      type: 'deferred',
      target: TARGET,
      content: { title: 'Evaluate handoffs', why_deferred: 'needs a spike', priority: 'medium' }
    })
    expect(response.entry).toMatchObject({
      id: 'QRK-1',
      type: 'deferred',
      sequence: 1,
      state: 'open',
      reviewed: false,
      content: {
        title: 'Evaluate handoffs',
        description: '**Why deferred:** needs a spike',
        priority: 'medium'
      }
    })
    expect(response.ledger).toMatchObject({ ledgerId: QUIRKY_KEY, tier: 'project' })
    const { issue } = await service.get({ id: 'QRK-1' })
    expect(issue).toMatchObject({ status: 'triage', kind: 'task', priority: 'medium' })
  })

  it('answers a filing that looks like an existing issue with matches and no entry', async () => {
    const { run } = setup()
    const request: LedgerRequest = {
      operation: 'file',
      type: 'bug',
      target: TARGET,
      content: {
        title: 'Remote install lock flake',
        description: 'd',
        severity: 'high',
        file: { path: 'a.ts', line: 1, base: { kind: 'project', id: 'p-quirky' } }
      }
    }
    await run(request, HUMAN)
    const second = await run(request)
    expect(second.entry).toBeUndefined()
    expect(second.matches).toMatchObject([
      { id: 'QRK-1', content: { file: 'a.ts:1', severity: 'high' } }
    ])
  })

  it('files decisions as decision records and lists them with issues', async () => {
    const { run } = setup()
    const filed = await run({
      operation: 'file',
      type: 'decision',
      target: TARGET,
      content: {
        title: 'Use SQLite',
        context: 'c',
        decision: 'd',
        consequences: 'q',
        status: 'accepted'
      }
    })
    expect(filed.entry).toMatchObject({
      id: 'QRK-D1',
      type: 'decision',
      content: { status: 'accepted', context: 'c' }
    })
    const listed = await run({ operation: 'list', target: TARGET })
    expect(listed.entries?.map((entry) => entry.id)).toEqual(['QRK-D1'])
  })

  it('maps list state and type filters through the status mapping', async () => {
    const { run, service } = setup()
    const open = await service.create(
      { target: QUIRKY_TARGET, kind: 'bug', title: 'Open bug here' },
      HUMAN
    )
    const done = await service.create(
      { target: QUIRKY_TARGET, kind: 'task', title: 'Finished task there' },
      HUMAN
    )
    const canceled = await service.create(
      { target: QUIRKY_TARGET, kind: 'idea', title: 'Dropped idea somewhere' },
      HUMAN
    )
    if (open.kind !== 'created' || done.kind !== 'created' || canceled.kind !== 'created') {
      throw new Error('expected created')
    }
    await service.update({ id: done.issue.id, status: 'done' }, HUMAN)
    await service.update(
      { id: canceled.issue.id, status: 'canceled', cancelReason: 'wont_do' },
      HUMAN
    )

    const ids = async (filters: NonNullable<LedgerRequest['filters']>) =>
      (await run({ operation: 'list', target: TARGET, filters })).entries?.map((entry) => entry.id)
    expect(await ids({ state: 'open' })).toEqual([open.issue.id])
    expect(await ids({ state: 'resolved' })).toEqual([done.issue.id])
    expect(await ids({ state: 'archived' })).toEqual([canceled.issue.id])
    expect(await ids({ type: 'proposal' })).toEqual([canceled.issue.id])
  })

  it('keeps decisions in open lists and out of resolved ones, matching their entry state', async () => {
    const { run, service } = setup()
    await run({
      operation: 'file',
      type: 'decision',
      target: TARGET,
      content: { title: 'Use SQLite', context: 'c', decision: 'd', consequences: 'q' }
    })
    await service.create({ target: QUIRKY_TARGET, kind: 'bug', title: 'Open bug here' }, HUMAN)
    const ids = async (state: 'open' | 'resolved') =>
      (await run({ operation: 'list', target: TARGET, filters: { state } })).entries?.map(
        (entry) => entry.id
      )
    expect(await ids('open')).toEqual(['QRK-1', 'QRK-D1'])
    expect(await ids('resolved')).toEqual([])
  })

  it('rejects a bulk state change with no partial commits when one selection is stale', async () => {
    const { run, service } = setup()
    const created: IssueRecord[] = []
    for (const title of ['First bulk item', 'Second bulk item']) {
      const result = await service.create({ target: QUIRKY_TARGET, kind: 'task', title }, HUMAN)
      if (result.kind !== 'created') {
        throw new Error('expected created')
      }
      created.push(result.issue)
    }
    const [first, second] = created
    await service.update({ id: second.id, title: 'Second bulk item edited' }, HUMAN)
    const error = await rejection(
      run({
        operation: 'bulk-state',
        target: TARGET,
        state: 'resolved',
        confirmed: true,
        selections: [
          { id: first.id, revision: first.revision },
          { id: second.id, revision: second.revision }
        ]
      })
    )
    expect(error).toMatchObject({ code: 'conflict' })
    expect((await service.get({ id: first.id })).issue.status).toBe('backlog')
  })

  it('reviews triage items as unreviewed candidates and moves state through the old vocabulary', async () => {
    const { run } = setup()
    const filed = await run({
      operation: 'file',
      type: 'proposal',
      target: TARGET,
      content: { title: 'Try something new', context: 'c', recommendation: 'r' }
    })
    const review = await run({ operation: 'review', target: TARGET })
    expect(review.candidates).toMatchObject([
      { entry: { id: 'QRK-1' }, stale: false, reason: 'unreviewed' }
    ])
    const archived = await run({
      operation: 'state',
      target: TARGET,
      id: 'QRK-1',
      state: 'archived',
      ifRevision: filed.entry?.revision
    })
    expect(archived.entry).toMatchObject({ state: 'archived', reviewed: true })
    const reopened = await run({ operation: 'state', target: TARGET, id: 'QRK-1', state: 'open' })
    expect(reopened.entry).toMatchObject({ state: 'open' })
  })

  it('maps edit content keys back and turns a stale ifRevision into a ledger conflict', async () => {
    const { run } = setup()
    await run({
      operation: 'file',
      type: 'bug',
      target: TARGET,
      content: {
        title: 'Edit me please',
        description: 'd',
        severity: 'low',
        file: { path: 'a.ts', base: { kind: 'project', id: 'p-quirky' } }
      }
    })
    const edited = await run({
      operation: 'edit',
      target: TARGET,
      id: 'QRK-1',
      ifRevision: 1,
      content: { title: 'Edited title', severity: 'critical' }
    })
    expect(edited.entry).toMatchObject({
      revision: 2,
      content: { title: 'Edited title', severity: 'critical' }
    })
    const error = await rejection(
      run({
        operation: 'edit',
        target: TARGET,
        id: 'QRK-1',
        ifRevision: 1,
        content: { title: 'x' }
      })
    )
    expect(error).toBeInstanceOf(LedgerError)
    expect(error).toMatchObject({ code: 'conflict' })
  })

  it('maps a decision edit of content.status onto the decision status', async () => {
    const { run } = setup()
    await run({
      operation: 'file',
      type: 'decision',
      target: TARGET,
      content: { title: 'Use SQLite', context: 'c', decision: 'd', consequences: 'q' }
    })
    const accepted = await run({
      operation: 'edit',
      target: TARGET,
      id: 'QRK-D1',
      content: { status: 'accepted' }
    })
    expect(accepted.entry).toMatchObject({ id: 'QRK-D1', content: { status: 'accepted' } })
    const error = await rejection(
      run({ operation: 'edit', target: TARGET, id: 'QRK-D1', content: { status: 'superseded' } })
    )
    expect(error).toMatchObject({ code: 'invalid-request' })
  })

  it('serves the UI catalog and stale threshold settings', async () => {
    const { run, service } = setup()
    await run({
      operation: 'file',
      type: 'proposal',
      target: TARGET,
      content: { title: 'Anything at all', context: 'c', recommendation: 'r' }
    })
    const catalog = await run({ operation: 'catalog' })
    expect(catalog.ledgers).toMatchObject([
      { ledgerId: QUIRKY_KEY, owner: { tier: 'project', id: 'p-quirky' }, entryCount: 1 }
    ])
    await run({ operation: 'settings', target: TARGET, staleAfterDays: 30, ifLedgerRevision: 1 })
    expect((await service.getSettings(QUIRKY_KEY)).staleDays).toBe(30)
  })

  it('rejects untranslated operations and leaves removal-preview to the old store', async () => {
    const { run } = setup()
    for (const operation of [
      'revert',
      'import',
      'delete-entries',
      'delete-ledger',
      'attach'
    ] as const) {
      expect(await rejection(run({ operation, target: TARGET }))).toMatchObject({
        code: 'unsupported',
        message: 'Update Quirky to use Issues for this action'
      })
    }
    expect(isTranslatedLedgerOperation('removal-preview')).toBe(false)
    expect(await rejection(run({ operation: 'removal-preview' }))).toBeInstanceOf(
      LedgerTranslationFallbackError
    )
  })
})
