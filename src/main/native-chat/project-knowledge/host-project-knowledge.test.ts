import { afterEach, describe, expect, it } from 'vitest'
import type { KnowledgeRefusal } from '../../../shared/project-knowledge/project-knowledge'
import {
  CHAT,
  openCheckPlanChat,
  removeCheckPlanChats
} from '../check-plan/check-plan-chat-test-support'
import type { ChatCheckPlan } from '../check-plan/host-check-plan'
import {
  commitIn,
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
  checklist: () => plan.checklist(),
  evidence: async () => null,
  lastEnd: () => null,
  linkTests: async () => {}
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
      lastEnd: () => ({ passed: false, at: failedAt })
    })
    await expect(chat.selected()).resolves.toEqual([lesson])
    failedAt = Date.now() + 60_000
    await expect(chat.selected()).resolves.toEqual([])
    expect((await chat.entry(lesson)).holds).toEqual([{ reason: 'check-failing', checkId: 'unit' }])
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
        revision: before.revision,
        holds: [{ reason: 'source', state }]
      })
      await chat.decide('confirm', APPROVED)
      await expect(chat.selected()).resolves.toEqual([APPROVED])
    }
  )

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

  it('says nothing is sent while the module is off', async () => {
    const { host, chat, id } = await openLearned()
    host.world.standing = { state: 'off' }
    await expect(chat.entry(id)).resolves.toMatchObject({ use: 'off' })
  })
})
