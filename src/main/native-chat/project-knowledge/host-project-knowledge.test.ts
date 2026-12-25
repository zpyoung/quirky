import { realpathSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { KnowledgeRefusal } from '../../../shared/project-knowledge/project-knowledge'
import { hasPersistedStructuredAgentSessionStore } from '../agent-session-journal/journal-host-database'
import {
  CHAT,
  openCheckPlanChat,
  removeCheckPlanChats
} from '../check-plan/check-plan-chat-test-support'
import { lastCheckEnd } from '../check-plan/check-verdicts'
import type { ChatCheckPlan } from '../check-plan/host-check-plan'
import {
  commitIn,
  NO_CHECKS,
  openKnowledgeHost,
  removeKnowledgeHosts,
  writeIn
} from './project-knowledge-host-test-support'

afterEach(() => {
  removeKnowledgeHosts()
  removeCheckPlanChats()
})

const FILES = { 'src/retry.ts': 'export const retryImport = 1\n', 'src/other.ts': 'other\n' }
const LESSON = {
  kind: 'failure-mode',
  text: 'retryImport loops for ever without a limit.',
  scope: { paths: ['src/retry.ts'], symbols: ['retryImport'] }
}
const TOKEN = `ghp_${'hunter2secret'.padEnd(36, '0')}`
const IMPORTING = { words: 'why does the import loop', symbols: ['retryImport'] }
const words = (text: string) => ({
  kind: 'guidance' as const,
  text,
  confidence: 'high' as const,
  scope: { paths: [], symbols: ['retryImport'] },
  conditions: []
})

function kept(outcome: KnowledgeRefusal | { id: string }): string {
  if (typeof outcome === 'string') {
    throw new Error(`refused: ${outcome}`)
  }
  return outcome.id
}

/** A chat in the first worktree whose agent proposed the lesson, which a person approved. */
async function openLearned() {
  const host = openKnowledgeHost()
  const first = host.worktree(FILES)
  const chat = host.chat('chat-1', first)
  chat.worksOn(IMPORTING)
  const id = kept(await chat.propose(LESSON))
  await chat.decide('approve', id)
  return { host, first, chat, id }
}

type Plan = ReturnType<typeof openCheckPlanChat>

/** A chat whose check failed on what it wrote first, and passes on what it wrote next. */
async function openFixedRegression(): Promise<Plan> {
  const plan = openCheckPlanChat('git')
  await plan.begin()
  plan.write('src/retry.ts', 'retryImport broken\n')
  await plan.run('pnpm unit src/retry.ts', { state: 'failed' })
  plan.write('src/retry.ts', 'retryImport fixed\n')
  await plan.run('pnpm unit src/retry.ts')
  return plan
}

const checkedBy = (plan: Plan): ChatCheckPlan => ({
  ...NO_CHECKS,
  checklist: () => plan.checklist(),
  lastEnd: (checkId) =>
    lastCheckEnd(checkId, plan.service.lastInput(CHAT), plan.records.results(CHAT))
})

describe('learning', () => {
  it('sends a proposal to no chat until a person approves it, through a restart', async () => {
    const host = openKnowledgeHost()
    const chat = host.chat('chat-1', host.worktree(FILES))
    chat.worksOn(IMPORTING)
    const id = kept(await chat.propose(LESSON, 'call-1'))
    await expect(chat.propose(LESSON, 'call-1')).resolves.toEqual({ id })
    await expect(chat.selected()).resolves.toEqual([])
    await expect(chat.entry(id)).resolves.toMatchObject({ status: 'provisional', use: 'waiting' })
    await chat.decide('approve', id)
    host.restart()
    await expect(chat.selected()).resolves.toEqual([id])
    await expect(chat.entry(id)).resolves.toMatchObject({
      status: 'active',
      basis: 'approved',
      use: 'sent-next',
      revision: 2,
      origin: { by: 'agent', sameWorkspace: true },
      matched: expect.arrayContaining(['retryImport'])
    })
  })

  it('is shown by a check only when that failed before the change and passes after it', async () => {
    const plan = openCheckPlanChat('git')
    await plan.begin()
    const host = openKnowledgeHost()
    const chat = host.chat(CHAT, { id: 'repo-1::/first', directory: plan.directory })
    host.checks.set(CHAT, checkedBy(plan))
    const propose = (text: string, more = {}) =>
      chat.propose({ ...LESSON, text, scope: { paths: ['src/**'] }, checkId: 'unit', ...more })
    plan.write('src/retry.ts', 'broken\n')
    await plan.run('pnpm unit src/retry.ts', { state: 'failed' })
    chat.worksOn({ files: [`${plan.directory}/src/retry.ts`] })
    const lesson = kept(await propose('Retries need a limit.'))
    const taste = kept(await propose('Prefer short retries.', { kind: 'preference' }))
    const elsewhere = kept(await propose('Docs need a limit.', { scope: { paths: ['docs/**'] } }))
    await expect(chat.review()).resolves.toEqual({ waiting: 3, verified: 0 })
    plan.write('src/retry.ts', 'fixed\n')
    await expect(chat.review()).resolves.toEqual({ waiting: 3, verified: 0 })
    await plan.run('pnpm unit src/retry.ts')
    await expect(chat.review()).resolves.toEqual({ waiting: 2, verified: 1 })
    await expect(chat.entry(lesson)).resolves.toMatchObject({
      status: 'active',
      basis: 'verified',
      evidence: { checkId: 'unit', title: 'Unit tests', runs: expect.any(Array) }
    })
    await expect(chat.entry(taste)).resolves.toMatchObject({ status: 'provisional' })
    await expect(chat.entry(elsewhere)).resolves.toMatchObject({ status: 'provisional' })

    let failedAt = 0
    host.checks.set(CHAT, {
      ...checkedBy(plan),
      lastEnd: () => ({ passed: false, at: failedAt, input: null })
    })
    await expect(chat.selected()).resolves.toEqual([lesson])
    failedAt = Date.now() + 60_000
    await expect(chat.selected()).resolves.toEqual([])
    expect((await chat.entry(lesson)).holds).toEqual([{ reason: 'check-failing', checkId: 'unit' }])
  })

  it('counts an edit however the agent named the file, and none outside the workspace', async () => {
    const plan = await openFixedRegression()
    const host = openKnowledgeHost()
    const linked = join(host.stateDirectory, 'linked')
    symlinkSync(plan.directory, linked)
    const chat = host.chat(CHAT, { id: 'repo-1::/first', directory: linked })
    host.checks.set(CHAT, checkedBy(plan))
    const real = join(realpathSync(plan.directory), 'src/retry.ts')
    const shownBy = async (file: string) => {
      const id = kept(await chat.propose({ ...LESSON, text: `Seen as ${file}.`, checkId: 'unit' }))
      chat.worksOn({ files: [file] })
      await chat.review()
      return chat.entry(id)
    }
    for (const file of [
      'file://elsewhere/src/retry.ts',
      join(host.stateDirectory, 'src/retry.ts')
    ]) {
      expect((await shownBy(file)).status, file).toBe('provisional')
    }
    for (const file of ['@src/retry.ts', real, `file://${real}`, join(linked, 'src/retry.ts')]) {
      await expect(shownBy(file), file).resolves.toMatchObject({
        basis: 'verified',
        conditions: [{ kind: 'symbol-gone', path: 'src/retry.ts', symbol: 'retryImport' }]
      })
    }
  })

  it('is not shown by a pass whose fix was undone, only by the pass of a new fix', async () => {
    const plan = await openFixedRegression()
    const host = openKnowledgeHost()
    const chat = host.chat(CHAT, { id: 'repo-1::/first', directory: plan.directory })
    host.checks.set(CHAT, checkedBy(plan))
    chat.worksOn({ files: [`${plan.directory}/src/retry.ts`] })
    plan.write('src/retry.ts', 'start\n')
    const id = kept(await chat.propose({ ...LESSON, checkId: 'unit' }))
    await expect(chat.review()).resolves.toEqual({ waiting: 1, verified: 0 })
    await expect(chat.entry(id)).resolves.toMatchObject({ status: 'provisional', basis: null })
    plan.write('src/retry.ts', 'retryImport fixed again\n')
    await plan.run('pnpm unit src/retry.ts')
    await expect(chat.review()).resolves.toEqual({ waiting: 0, verified: 1 })
  })

  it('holds back what a check showed while an undo has the files it failed on back', async () => {
    const plan = await openFixedRegression()
    const host = openKnowledgeHost()
    const chat = host.chat(CHAT, { id: 'repo-1::/first', directory: plan.directory })
    host.checks.set(CHAT, checkedBy(plan))
    chat.worksOn({ files: ['src/retry.ts'] })
    const id = kept(await chat.propose({ ...LESSON, checkId: 'unit' }))
    await expect(chat.review()).resolves.toEqual({ waiting: 0, verified: 1 })
    const holdsWith = async (content: string) => {
      plan.write('src/retry.ts', content)
      await plan.checklist()
      return (await chat.entry(id)).holds
    }
    const failing = [{ reason: 'check-failing', checkId: 'unit' }]
    await expect(holdsWith('retryImport fixed\n')).resolves.toEqual([])
    // A yes to the fixed files is none to the broken ones.
    await chat.decide('confirm', id)
    await expect(holdsWith('retryImport broken\n')).resolves.toEqual(failing)
    await expect(chat.selected()).resolves.toEqual([])
    await expect(holdsWith('retryImport fixed\n')).resolves.toEqual([])
    await expect(holdsWith('retryImport broken\n')).resolves.toEqual(failing)
    await chat.decide('confirm', id)
    await expect(holdsWith('retryImport broken\n')).resolves.toEqual([])
    await expect(chat.selected()).resolves.toEqual([id])
  })

  it.each([
    ['kind', { kind: 'guidance' }],
    ['no-paths', { scope: { symbols: ['retryImport'] } }],
    [
      'from-source',
      { resource: { locator: 'guide', revision: 'r1', provenance: { label: 'Guide' } } }
    ],
    ['replaces-approved', {}],
    [undefined, { supersedes: undefined }]
  ] as const)('says when no check can stand in for the person: %s', async (checkBar, more) => {
    const { chat, id } = await openLearned()
    const text = 'retryImport stops after three tries.'
    const proposal = { ...LESSON, text, supersedes: id, checkId: 'unit', ...more }
    const proposed = await chat.propose(proposal)
    expect(proposed).toEqual({ id: kept(proposed), ...(checkBar ? { checkBar } : {}) })
  })

  it('goes on sending what the last request held while it may, and stops when it may not', async () => {
    const { chat, first, id } = await openLearned()
    chat.wasSent(id)
    chat.worksOn({ words: 'now write about invoices', symbols: ['invoiceTotal'] })
    await expect(chat.selected()).resolves.toEqual([id])
    await expect(chat.entry(id)).resolves.toMatchObject({ use: 'sent-next', matched: [] })
    writeIn(first.directory, 'src/retry.ts', 'export const importAgain = 1\n')
    await expect(chat.selected()).resolves.toEqual([])
    await chat.decide('confirm', id)
    chat.wasSent()
    await expect(chat.entry(id)).resolves.toMatchObject({ use: 'not-relevant' })
  })

  it('keeps an approved entry in force when a check shows one that would replace it', async () => {
    const plan = await openFixedRegression()
    const host = openKnowledgeHost()
    const chat = host.chat(CHAT, { id: 'repo-1::/first', directory: plan.directory })
    host.checks.set(CHAT, checkedBy(plan))
    chat.worksOn({ ...IMPORTING, files: ['src/retry.ts'] })
    const id = kept(await chat.propose(LESSON))
    await chat.decide('approve', id)
    const next = kept(
      await chat.propose({
        ...LESSON,
        text: 'retryImport stops after three tries.',
        supersedes: id,
        checkId: 'unit'
      })
    )
    await expect(chat.review()).resolves.toEqual({ waiting: 1, verified: 0 })
    await expect(chat.selected()).resolves.toEqual([id])
    await expect(chat.entry(next)).resolves.toMatchObject({
      status: 'provisional',
      evidence: { checkId: 'unit' }
    })
    await chat.decide('approve', next)
    await expect(chat.selected()).resolves.toEqual([next])
    await expect(chat.entry(id)).resolves.toMatchObject({
      status: 'superseded',
      supersededBy: next,
      text: LESSON.text
    })
  })

  it.each(['reject', 'delete'] as const)(
    'puts back what an entry replaced once a person %ss that entry',
    async (kind) => {
      const { chat, id } = await openLearned()
      const text = 'retryImport stops after three tries.'
      const next = kept(await chat.propose({ ...LESSON, text, supersedes: id }))
      await chat.decide('approve', next)
      await expect(chat.selected()).resolves.toEqual([next])
      await (kind === 'delete' ? chat.change({ kind, id: next }) : chat.decide(kind, next))
      await expect(chat.selected()).resolves.toEqual([id])
      const old = await chat.entry(id)
      expect(old).toMatchObject({ status: 'active', basis: 'approved', text: LESSON.text })
      expect(old).not.toHaveProperty('supersededBy')
      const { history } = await chat.read(id)
      expect(history?.events.at(-1)).toMatchObject({ by: 'person', what: 'restored' })
    }
  )

  it.each([
    ['looks-like-credential', { text: 'Use postgres://admin:hunter2secret@db.internal/prod' }],
    [
      'looks-like-credential',
      {
        resource: {
          locator: 'https://me:hunter2secret@example.com/guide',
          revision: 'r1',
          provenance: { label: 'Guide' }
        }
      }
    ],
    ['looks-like-credential', { conditions: [{ kind: 'file-changed', path: `conf/${TOKEN}` }] }],
    ['looks-like-credential', { checkId: TOKEN }],
    ['cannot-watch', { conditions: [{ kind: 'file-changed', path: 'src/**' }] }],
    ['cannot-watch', { conditions: [{ kind: 'file-changed', path: 'src' }] }],
    ['cannot-watch', { conditions: [{ kind: 'file-changed', path: 'src/nope.ts' }] }],
    ['looks-like-reasoning', { text: '<thinking>maybe the loop</thinking> It loops.' }],
    ['too-long', { text: 'é'.repeat(700) }],
    ['unknown-entry', { supersedes: 'kn_not-there-at-all' }]
  ] as const)('refuses a proposal as %s and stores none of it', async (reason, more) => {
    const host = openKnowledgeHost()
    const chat = host.chat('chat-1', host.worktree(FILES))
    await expect(chat.propose({ ...LESSON, ...more })).resolves.toBe(reason)
    expect((await chat.read()).entries).toEqual([])
    expect(host.storedBytes().includes('hunter2secret')).toBe(false)
  })
})

describe('boundaries', () => {
  it('reaches a second worktree of the project, and no other project or host', async () => {
    const { host, first, id } = await openLearned()
    const second = host.chat('chat-2', host.beside(first, 'second'))
    second.worksOn(IMPORTING)
    await expect(second.selected()).resolves.toEqual([id])
    expect((await second.entry(id)).origin.sameWorkspace).toBe(false)

    const strangers = [
      host.chat('chat-3', host.folder('one')),
      host.chat('chat-4', first, 'ssh:elsewhere')
    ]
    for (const stranger of strangers) {
      stranger.worksOn(IMPORTING)
      await expect(stranger.selected()).resolves.toEqual([])
      expect((await stranger.read()).entries).toEqual([])
      await expect(stranger.conflict(id, 'pinned', 'any words at all')).resolves.toBe(
        'unknown-entry'
      )
      await expect(stranger.change({ kind: 'approve', id, revision: 2 })).resolves.toEqual({
        ok: false,
        reason: 'changed'
      })
      await stranger.change({ kind: 'delete', id })
    }
    await expect(second.selected()).resolves.toEqual([id])
  })

  it('has none where a workspace belongs to two projects or to no project', async () => {
    const { host, chat } = await openLearned()
    host.world.projects.push({ id: 'project-2', displayName: 'Both', sourceRepoIds: ['repo-1'] })
    await expect(chat.selected()).resolves.toEqual([])
    await expect(chat.read()).resolves.toMatchObject({ project: null, entries: [] })
    await expect(chat.propose(LESSON)).resolves.toBe('no-project')
  })

  it('follows its repository to the project’s new id, and leaves a live project its own', async () => {
    const { host, chat, id } = await openLearned()
    host.world.projects = [{ id: 'github:acme', displayName: 'Acme', sourceRepoIds: ['repo-1'] }]
    await expect(chat.selected()).resolves.toEqual([id])
    host.world.projects = [
      { id: 'github:acme', displayName: 'Acme', sourceRepoIds: ['repo-2'] },
      { id: 'project-3', displayName: 'Three', sourceRepoIds: ['repo-1'] }
    ]
    await expect(chat.selected()).resolves.toEqual([])
  })
})

describe('doubt', () => {
  it('holds an entry back only on the branch whose instructions it goes against', async () => {
    const { host, first, chat, id } = await openLearned()
    const branch = host.beside(first, 'branch')
    const rule = 'Never put a limit on   retryImport here.'
    writeIn(branch.directory, 'AGENTS.md', `# Rules\n${rule}\n`)
    writeIn(branch.directory, 'notes.md', `${rule}\n`)
    commitIn(branch.directory)
    const other = host.chat('chat-2', branch)
    other.worksOn(IMPORTING)
    await expect(other.conflict(id, 'AGENTS.md', 'words that are not there')).resolves.toBe(
      'not-found'
    )
    await expect(other.conflict(id, 'notes.md', rule)).resolves.toBe('not-found')
    await expect(other.selected()).resolves.toEqual([id])

    await expect(other.conflict(id, 'AGENTS.md', rule)).resolves.toBe('held')
    await expect(other.selected()).resolves.toEqual([])
    await expect(other.entry(id)).resolves.toMatchObject({
      use: 'held',
      status: 'active',
      text: LESSON.text,
      holds: [{ reason: 'conflicts', where: 'AGENTS.md' }]
    })
    await expect(chat.selected()).resolves.toEqual([id])

    writeIn(branch.directory, 'AGENTS.md', '# Rules\n')
    await expect(other.selected()).resolves.toEqual([id])
  })

  it('holds an entry back while a pin goes against it', async () => {
    const { chat, id } = await openLearned()
    await chat.pin('This time retryImport must go on without a limit.')
    await expect(
      chat.conflict(id, 'pinned', 'retryImport must go on without a limit')
    ).resolves.toBe('held')
    await expect(chat.selected()).resolves.toEqual([])
    await chat.decide('confirm', id)
    await expect(chat.selected()).resolves.toEqual([id])
  })

  it('is stale after a refactoring until a person looks, and stays right elsewhere', async () => {
    const { host, first, chat, id } = await openLearned()
    const second = host.chat('chat-2', host.beside(first, 'second'))
    second.worksOn(IMPORTING)
    writeIn(first.directory, 'src/retry.ts', 'export const retryImports = 1\n')
    await expect(chat.selected()).resolves.toEqual([])
    expect((await chat.entry(id)).holds).toEqual([
      { reason: 'symbol-gone', path: 'src/retry.ts', symbol: 'retryImport' }
    ])
    await expect(second.selected()).resolves.toEqual([id])

    await chat.decide('confirm', id)
    await expect(chat.selected()).resolves.toEqual([id])
    const { history } = await chat.read(id)
    expect(history?.events.map(({ what }) => what)).toEqual(['proposed', 'approved', 'confirmed'])
  })

  it('takes a branch’s Still true for that branch, and goes on watching the others', async () => {
    const { host, first, chat } = await openLearned()
    const id = kept(
      await chat.propose({
        ...LESSON,
        text: 'retryImport reads the other file first.',
        conditions: [{ kind: 'file-changed', path: 'src/other.ts' }]
      })
    )
    await chat.decide('approve', id)
    const branch = host.beside(first, 'branch')
    const other = host.chat('chat-2', branch)
    const holdsOf = async ({ entry }: typeof chat) =>
      (await entry(id)).holds.map(({ reason }) => reason)
    writeIn(branch.directory, 'src/retry.ts', 'renamed\n')
    writeIn(branch.directory, 'src/other.ts', 'edited there\n')
    await expect(holdsOf(other)).resolves.toEqual(['file-changed', 'symbol-gone'])
    await other.decide('confirm', id)
    await expect(holdsOf(other)).resolves.toEqual([])
    await expect(holdsOf(chat)).resolves.toEqual([])

    writeIn(first.directory, 'src/retry.ts', 'renamed\n')
    writeIn(first.directory, 'src/other.ts', 'edited here\n')
    await expect(holdsOf(chat)).resolves.toEqual(['file-changed', 'symbol-gone'])
    writeIn(branch.directory, 'src/other.ts', 'edited there again\n')
    await expect(holdsOf(other)).resolves.toEqual(['file-changed'])
  })

  it('keeps a branch’s conflict when a person elsewhere says it is still true', async () => {
    const { host, first, chat, id } = await openLearned()
    const branch = host.beside(first, 'branch')
    const rule = 'Never put a limit on retryImport here.'
    writeIn(branch.directory, 'AGENTS.md', rule)
    const other = host.chat('chat-2', branch)
    await expect(other.conflict(id, 'AGENTS.md', rule)).resolves.toBe('held')
    await chat.decide('confirm', id)
    expect((await other.entry(id)).holds).toEqual([
      { reason: 'conflicts', where: 'AGENTS.md', quote: rule }
    ])
    await other.decide('confirm', id)
    expect((await other.entry(id)).holds).toEqual([])
  })

  it('stops watching for a name that a correction leaves out', async () => {
    const { first, chat, id } = await openLearned()
    writeIn(first.directory, 'src/retry.ts', 'export const importAgain = 1\n')
    const { revision } = await chat.entry(id)
    const { conditions: _none, ...entry } = words('importAgain loops for ever without a limit.')
    const scope = { paths: ['src/retry.ts'], symbols: ['importAgain'] }
    await chat.change({ kind: 'correct', id, revision, entry: { ...entry, scope } })
    await expect(chat.entry(id)).resolves.toMatchObject({
      holds: [],
      conditions: [{ kind: 'symbol-gone', path: 'src/retry.ts', symbol: 'importAgain' }]
    })
  })

  it('watches a file it names until that changes', async () => {
    const { first, chat } = await openLearned()
    const id = 'kn_watching-1'
    await chat.change({
      kind: 'add',
      id,
      entry: {
        ...words('Read the other file before retryImport.'),
        conditions: [{ kind: 'file-changed', path: 'src/other.ts' }]
      }
    })
    await expect(chat.entry(id)).resolves.toMatchObject({ holds: [] })
    writeIn(first.directory, 'src/other.ts', 'edited\n')
    expect((await chat.entry(id)).holds).toEqual([{ reason: 'file-changed', path: 'src/other.ts' }])
    await chat.decide('confirm', id)
    expect((await chat.entry(id)).holds).toEqual([])
  })
})

describe('a linked resource', () => {
  const linked = (name: string, text: string) => ({
    kind: 'add' as const,
    id: `kn_resource-${name}`,
    entry: {
      ...words(text),
      resource: {
        locator: `resource:${name}`,
        revision: 'r1',
        digest: 'a'.repeat(64),
        provenance: { label: 'Importer guide', url: 'https://example.com/guide' }
      }
    }
  })
  const APPROVED = 'kn_resource-approved'

  async function openLinked() {
    const host = openKnowledgeHost()
    const chat = host.chat('chat-1', host.worktree(FILES))
    chat.worksOn(IMPORTING)
    const says = (
      state: 'current' | 'stale' | 'revoked' | 'superseded' | 'missing',
      revision: string | null = 'r1',
      digest: string | null = 'a'.repeat(64)
    ) => host.sources.set('resource:approved', { state, revision, digest })
    says('current')
    await chat.change(linked('rejected', 'retryImport needs no limit.'))
    await chat.change(linked('approved', 'retryImport takes its limit from settings.'))
    return { host, chat, says }
  }

  it('waits for a yes, and a rejected one is never sent or proposed again', async () => {
    const { chat } = await openLinked()
    await expect(chat.selected()).resolves.toEqual([])
    await chat.decide('reject', 'kn_resource-rejected')
    await chat.decide('approve', APPROVED)
    await expect(chat.selected()).resolves.toEqual([APPROVED])
    await expect(
      chat.propose({ kind: 'guidance', text: 'retryImport  needs no limit.' })
    ).resolves.toBe('rejected-before')
  })

  it.each([
    ['changed', 'current', 'r2', null],
    ['changed', 'current', 'r1', 'b'.repeat(64)],
    ['stale', 'stale', 'r1', null],
    ['revoked', 'revoked', null, null],
    ['superseded', 'superseded', null, null]
  ] as const)(
    'is up for review once its source is %s, with what was decided unchanged',
    async (state, said, revision, digest) => {
      const { chat, says } = await openLinked()
      await chat.decide('approve', APPROVED)
      const before = await chat.entry(APPROVED)
      says(said, revision, digest)
      await expect(chat.selected()).resolves.toEqual([])
      const after = await chat.entry(APPROVED)
      expect(after).toMatchObject({
        text: before.text,
        status: 'active',
        basis: 'approved',
        holds: [{ reason: 'source', state }]
      })
      // Nobody decides about it from a view that didn't show that.
      await expect(
        chat.change({ kind: 'confirm', id: APPROVED, revision: before.revision })
      ).resolves.toEqual({ ok: false, reason: 'changed' })
      await expect(chat.selected()).resolves.toEqual([])
      await chat.decide('confirm', APPROVED)
      await expect(chat.selected()).resolves.toEqual([APPROVED])
    }
  )

  it('is up for review again when its source changes a second time', async () => {
    const { chat, says } = await openLinked()
    await chat.decide('approve', APPROVED)
    for (const digest of ['b', 'c']) {
      says('current', 'r1', digest.repeat(64))
      await expect(chat.selected()).resolves.toEqual([])
      await chat.decide('confirm', APPROVED)
      await expect(chat.selected()).resolves.toEqual([APPROVED])
    }
  })

  it('notices other content of a revision whose reader kept no digest', async () => {
    const { host, chat } = await openLinked()
    const source = { state: 'current' as const, revision: 'r1' }
    host.sources.set('resource:plain', { ...source, digest: 'a'.repeat(64) })
    const { id, entry, kind } = linked('plain', 'retryImport reads the plain guide.')
    await chat.change({
      kind,
      id,
      entry: { ...entry, resource: { ...entry.resource, digest: null } }
    })
    await chat.read()
    await chat.decide('approve', id)
    await expect(chat.selected()).resolves.toEqual([id])
    host.sources.set('resource:plain', { ...source, digest: 'b'.repeat(64) })
    await expect(chat.selected()).resolves.toEqual([])
  })

  it('can’t be approved from a view that is older than its source’s withdrawal', async () => {
    const { chat, says } = await openLinked()
    const { revision } = await chat.entry(APPROVED)
    says('revoked', null, null)
    await expect(chat.selected()).resolves.toEqual([])
    await expect(chat.change({ kind: 'approve', id: APPROVED, revision })).resolves.toEqual({
      ok: false,
      reason: 'changed'
    })
    await expect(chat.entry(APPROVED)).resolves.toMatchObject({
      status: 'provisional',
      resource: { state: 'revoked' }
    })
  })

  it('keeps an approved entry and its history when only the bookmark is deleted', async () => {
    const { host, chat, says } = await openLinked()
    await chat.decide('approve', APPROVED)
    says('missing', null, null)
    await expect(chat.selected()).resolves.toEqual([APPROVED])
    host.sources.delete('resource:approved')
    host.restart()
    await expect(chat.selected()).resolves.toEqual([APPROVED])
    const { history } = await chat.read(APPROVED)
    expect(history?.events.map(({ what }) => what)).toEqual(
      expect.arrayContaining(['added', 'approved'])
    )
  })

  it('stays in doubt when a withdrawn source is then removed or says it is fine', async () => {
    const { chat, says } = await openLinked()
    await chat.decide('approve', APPROVED)
    says('revoked', null, null)
    await expect(chat.selected()).resolves.toEqual([])
    says('missing', null, null)
    await expect(chat.selected()).resolves.toEqual([])
    says('current')
    await expect(chat.selected()).resolves.toEqual([])
  })
})

describe('a person’s say', () => {
  it.each(['correct', 'confirm'] as const)(
    'can’t %s an entry from a view that is older than a conflict',
    async (kind) => {
      const { chat, id } = await openLearned()
      const { revision } = await chat.entry(id)
      await chat.pin('This time retryImport must go on without a limit.')
      await chat.conflict(id, 'pinned', 'retryImport must go on without a limit')
      const { conditions: _none, ...entry } = words('retryImport stops after three tries.')
      await expect(
        chat.change(kind === 'correct' ? { kind, id, revision, entry } : { kind, id, revision })
      ).resolves.toEqual({ ok: false, reason: 'changed' })
      expect((await chat.entry(id)).holds).toMatchObject([{ reason: 'conflicts' }])
    }
  )

  it('corrects the revision on screen, and keeps the old words in the history alone', async () => {
    const { chat, id } = await openLearned()
    const { conditions: _none, ...entry } = words('retryImport stops after three tries.')
    await expect(chat.change({ kind: 'correct', id, revision: 1, entry })).resolves.toEqual({
      ok: false,
      reason: 'changed'
    })
    await expect(chat.change({ kind: 'correct', id, revision: 2, entry })).resolves.toMatchObject({
      ok: true
    })
    await expect(chat.entry(id)).resolves.toMatchObject({ text: entry.text, revision: 3 })
    const { history } = await chat.read(id)
    expect(history?.events.at(-1)).toMatchObject({
      by: 'person',
      what: 'corrected',
      detail: LESSON.text
    })
  })

  it('deletes the words from every file of the store, and a late repeat brings none back', async () => {
    const { host, chat } = await openLearned()
    const id = 'kn_to-delete-1'
    const add = { kind: 'add' as const, id, entry: words('retryImport canary-before.') }
    await chat.change(add)
    const { conditions: _none, ...entry } = words(`canary-after ${'and more words '.repeat(60)}`)
    await chat.change({ kind: 'correct', id, revision: 1, entry })
    expect(host.storedBytes().includes('canary-after')).toBe(true)
    await expect(chat.change({ kind: 'delete', id })).resolves.toMatchObject({ ok: true })
    expect(host.storedBytes().includes('canary-before')).toBe(false)
    expect(host.storedBytes().includes('canary-after')).toBe(false)
    await chat.change(add)
    expect((await chat.read(id)).entries.map((each) => each.id)).not.toContain(id)
    expect((await chat.read(id)).history).toEqual({ id, events: [] })
  })

  it('drops what a removed project knew from every file of the store, and nothing of another', async () => {
    const { host, chat, id } = await openLearned()
    const [one, two] = [host.folder('one'), host.folder('two')]
    const [gone, kept] = [host.chat('chat-2', one), host.chat('chat-3', two)]
    await gone.change({ kind: 'add', id: 'kn_in-folder-1', entry: words('canary-gone.') })
    await kept.change({ kind: 'add', id: 'kn_in-folder-2', entry: words('canary-kept.') })
    host.forgetProject(one.id)
    expect(host.storedBytes().includes('canary-gone')).toBe(false)
    expect(host.storedBytes().includes(one.id)).toBe(false)
    expect((await kept.read()).entries).toHaveLength(1)
    await expect(chat.entry(id)).resolves.toMatchObject({ status: 'active' })
  })

  it('keeps the chat host needed while a folder’s entry is left, even with every chat gone', async () => {
    const host = openKnowledgeHost()
    const folder = host.folder('one')
    const chat = host.chat('chat-1', folder)
    await chat.change({ kind: 'add', id: 'kn_in-folder-1', entry: words('Keep it short.') })
    expect(hasPersistedStructuredAgentSessionStore(host.stateDirectory)).toBe(true)
    host.forgetProject(folder.id)
    expect(hasPersistedStructuredAgentSessionStore(host.stateDirectory)).toBe(false)
  })

  it('tells every chat of the project, and no other, how many proposals still wait', async () => {
    const { host, first, chat } = await openLearned()
    const others = {
      second: host.chat('chat-2', host.beside(first, 'second')),
      stranger: host.chat('chat-3', host.folder('one'))
    }
    const one = kept(await chat.propose({ ...LESSON, text: 'retryImport reads twice.' }))
    const two = kept(await chat.propose({ ...LESSON, text: 'retryImport writes once.' }))
    const [own, second, stranger] = [vi.fn(), vi.fn(), vi.fn()]
    const stop = chat.onDecided(own)
    others.second.onDecided(second)
    others.stranger.onDecided(stranger)
    await chat.decide('approve', one)
    await vi.waitFor(() => expect(second).toHaveBeenLastCalledWith(1))
    expect(own).toHaveBeenLastCalledWith(1)
    stop()
    await chat.change({ kind: 'delete', id: two })
    await vi.waitFor(() => expect(second).toHaveBeenLastCalledWith(0))
    expect(own).toHaveBeenCalledTimes(1)
    expect(stranger).not.toHaveBeenCalled()
  })

  it('says nothing is sent while the module is off', async () => {
    const { host, chat, id } = await openLearned()
    host.world.standing = { state: 'off' }
    await expect(chat.entry(id)).resolves.toMatchObject({ use: 'off' })
  })
})
