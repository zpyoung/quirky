import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type {
  LedgerActor,
  LedgerEntry,
  LedgerEntryType,
  LedgerOwner,
  LedgerRecord,
  LedgerState
} from '../../shared/ledger'
import { IssueStore } from './issue-store'
import { fixtureCatalog, QUIRKY_TARGET } from './issues-fixtures'
import { IssuesService } from './issues-service'

const AGENT: LedgerActor = { kind: 'agent', tool: 'claude', model: 'opus', providerSessionId: 's1' }
const CREATED = '2026-01-10T00:00:00.000Z'
const UPDATED = '2026-02-01T00:00:00.000Z'
const NOW = Date.parse('2026-03-01T00:00:00.000Z')

const directories: string[] = []

function location(path: string, line: number) {
  return { path, line, base: { kind: 'project', id: 'p-quirky' } }
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function entry(
  type: LedgerEntryType,
  sequence: number,
  content: Record<string, unknown>,
  state: LedgerState = 'open'
): LedgerEntry {
  return {
    id: `${type}-${sequence}`,
    type,
    sequence,
    revision: 1,
    content,
    state,
    reviewed: false,
    origin: { workspaceId: 'repo-quirky::/work/quirky', branch: 'main' },
    createdAt: CREATED,
    updatedAt: UPDATED,
    history: [
      {
        revision: 1,
        at: CREATED,
        actor: AGENT,
        before: null,
        after: { content, state, reviewed: false },
        changedFields: Object.keys(content)
      }
    ],
    latestContentActor: AGENT
  }
}

function record(ledgerId: string, owner: LedgerOwner | null, entries: LedgerEntry[]): LedgerRecord {
  return {
    version: 1,
    ledgerId,
    tier: (owner ?? { tier: 'project' }).tier,
    revision: 1,
    owner,
    formerOwner: owner ? null : { tier: 'project', id: 'p-quirky' },
    runtime: { runtimeId: 'runtime', profileId: 'profile' },
    entryCount: entries.length,
    nextSequence: Math.max(0, ...entries.map((item) => item.sequence)) + 1,
    staleAfterDays: 90,
    sourceEquivalences: [],
    entries,
    importAnchors: {},
    metadataHistory: []
  }
}

function setup(files: Record<string, LedgerRecord | string>) {
  const directory = mkdtempSync(join(tmpdir(), 'issues-conversion-'))
  directories.push(directory)
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(
      join(directory, name),
      typeof content === 'string' ? content : JSON.stringify(content)
    )
  }
  const store = new IssueStore({ profileDirectory: ':memory:' })
  const service = new IssuesService({
    db: store,
    catalog: () => fixtureCatalog(),
    ledgerDirectory: directory,
    now: () => NOW
  })
  return { directory, service }
}

const bug = entry('bug', 1, {
  title: 'Reattach quarantine misses a swap path',
  file: location('src/main/pty/reattach.ts', 88),
  description: 'Only 3 of 4 paths arm it.',
  severity: 'high'
})
const deferred = entry('deferred', 2, {
  title: 'Evaluate focused handoffs',
  why_deferred: 'needs a handoff spike',
  priority: 'medium'
})
const decision = entry('decision', 3, {
  title: 'Use SQLite for issues',
  context: 'Need atomic claims',
  decision: 'One SQLite file per profile',
  consequences: 'Downgrades ignore it',
  status: 'accepted'
})

describe('ledger conversion', () => {
  it('maps entries to issues and decisions, keeps old ids as aliases, and never touches the ledger file', async () => {
    const file = 'ledger-project-ledger.json'
    const { directory, service } = setup({
      [file]: record('project-ledger', { tier: 'project', id: 'p-quirky' }, [
        bug,
        deferred,
        decision
      ])
    })
    const before = readFileSync(join(directory, file), 'utf8')
    const modified = statSync(join(directory, file)).mtimeMs

    const summary = await service.convertLedgers()

    expect(summary).toMatchObject({ converted: 3, skipped: 0, unplaced: [], fromGroup: [] })
    const issue = (await service.get({ id: 'bug-1' })).issue
    expect(issue).toMatchObject({
      id: 'QRK-1',
      kind: 'bug',
      status: 'backlog',
      priority: 'high',
      location: { path: 'src/main/pty/reattach.ts', line: 88 },
      aliases: ['bug-1'],
      description: 'Only 3 of 4 paths arm it.',
      createdAt: Date.parse(CREATED),
      lastTouchedAt: Date.parse(UPDATED)
    })
    expect(issue.filedBy).toMatchObject({
      kind: 'agent',
      tool: 'claude',
      worktreeId: 'repo-quirky::/work/quirky'
    })
    const task = (await service.get({ id: 'deferred-2' })).issue
    expect(task).toMatchObject({ id: 'QRK-2', kind: 'task', priority: 'medium' })
    expect(task.description).toBe('**Why deferred:** needs a handoff spike')
    const converted = await service.getDecision({ id: 'decision-3' })
    expect(converted.decision).toMatchObject({
      id: 'QRK-D1',
      status: 'accepted',
      context: 'Need atomic claims'
    })
    expect(converted.activity[0].type).toBe('converted')

    expect(readFileSync(join(directory, file), 'utf8')).toBe(before)
    expect(statSync(join(directory, file)).mtimeMs).toBe(modified)
    expect((await service.summary({ target: QUIRKY_TARGET })).lastConversion?.converted).toBe(3)
  })

  it('maps states, severities and the other entry types', async () => {
    const { service } = setup({
      'ledger-a.json': record('a', { tier: 'project', id: 'p-quirky' }, [
        entry(
          'bug',
          1,
          { title: 'Crash', file: location('a.ts', 1), description: 'd', severity: 'critical' },
          'resolved'
        ),
        entry(
          'test-gap',
          2,
          { title: 'Gap', file_under_test: location('b.ts', 2), reason_skipped: 'slow' },
          'archived'
        ),
        entry('proposal', 3, { title: 'Idea', context: 'ctx', recommendation: 'do it' })
      ])
    })
    await service.convertLedgers()
    const issues = (await service.list({ target: QUIRKY_TARGET })).issues
    const byAlias = (alias: string) => issues.find((issue) => issue.aliases.includes(alias))
    expect(byAlias('bug-1')).toMatchObject({ status: 'done', priority: 'urgent', kind: 'bug' })
    expect(byAlias('test-gap-2')).toMatchObject({
      status: 'canceled',
      cancelReason: 'wont_do',
      kind: 'test_gap',
      priority: 'none'
    })
    expect(byAlias('proposal-3')?.kind).toBe('idea')
    expect(byAlias('proposal-3')?.description).toBe('**Context:** ctx\n\n**Recommendation:** do it')
  })

  it('is idempotent and picks up entries added to a ledger later', async () => {
    const file = 'ledger-a.json'
    const { directory, service } = setup({
      [file]: record('a', { tier: 'project', id: 'p-quirky' }, [bug, deferred])
    })
    await service.convertLedgers()
    const again = await service.convertLedgers()
    expect(again).toMatchObject({ converted: 0, skipped: 2 })

    writeFileSync(
      join(directory, file),
      JSON.stringify(
        record('a', { tier: 'project', id: 'p-quirky' }, [
          bug,
          deferred,
          entry('bug', 4, {
            title: 'Filed after a downgrade',
            file: location('c.ts', 3),
            description: 'late',
            severity: 'low'
          })
        ])
      )
    )
    const later = await service.convertLedgers()
    expect(later).toMatchObject({ converted: 1, skipped: 2 })
    expect((await service.list({ target: QUIRKY_TARGET })).issues).toHaveLength(3)
  })

  it('skips an unreadable file and still converts the others', async () => {
    const { service } = setup({
      'ledger-bad.json': '{ not json',
      'ledger-good.json': record('good', { tier: 'project', id: 'p-quirky' }, [bug])
    })
    const summary = await service.convertLedgers()
    expect(summary.converted).toBe(1)
    expect(summary.unplaced).toMatchObject([{ ledgerId: 'bad', entryId: null }])
  })

  it('places group entries on the first project with a from-group label, and single-member groups without one', async () => {
    const { service } = setup({
      'ledger-group.json': record('group', { tier: 'group', id: 'g-platform' }, [bug, deferred]),
      'ledger-notes.json': record('notes', { tier: 'group', id: 'g-notes' }, [
        entry('deferred', 1, { title: 'Folder note', why_deferred: 'later', priority: 'low' })
      ])
    })
    const summary = await service.convertLedgers()
    expect(summary.fromGroup).toEqual([
      { issueId: 'QRK-1', groupName: 'platform' },
      { issueId: 'QRK-2', groupName: 'platform' }
    ])
    const quirky = (await service.list({ target: QUIRKY_TARGET })).issues
    expect(quirky.map((issue) => issue.labels.map((label) => label.name))).toEqual([
      ['from-group'],
      ['from-group']
    ])
    const folder = (await service.list({ target: { workspace: 'f-notes' } })).issues
    expect(folder).toMatchObject([{ id: 'NTS-1', labels: [] }])
  })

  it('stores a colliding alias with the ledger id suffix and reports it', async () => {
    const { service } = setup({
      'ledger-aaaaaaaa-1111.json': record('aaaaaaaa-1111', { tier: 'project', id: 'p-quirky' }, [
        bug
      ]),
      'ledger-bbbbbbbb-2222.json': record('bbbbbbbb-2222', { tier: 'group', id: 'g-platform' }, [
        bug
      ])
    })
    const summary = await service.convertLedgers()
    expect(summary.aliasCollisions).toEqual([{ alias: 'bug-1', storedAs: 'bug-1@bbbbbbbb' }])
    expect((await service.get({ id: 'bug-1', target: QUIRKY_TARGET })).issue.id).toBe('QRK-1')
    expect((await service.get({ id: 'bug-1@bbbbbbbb' })).issue.id).toBe('QRK-2')
  })

  it('places a detached ledger by its former owner and reports it unplaced when that project is gone', async () => {
    const detached = record('detached', null, [bug])
    const orphan = record('orphan', null, [deferred])
    orphan.formerOwner = { tier: 'project', id: 'p-removed' }
    const { service } = setup({ 'ledger-detached.json': detached, 'ledger-orphan.json': orphan })
    const summary = await service.convertLedgers()
    expect(summary.converted).toBe(1)
    expect(summary.unplaced).toMatchObject([{ ledgerId: 'orphan', entryId: 'deferred-2' }])
  })
})
