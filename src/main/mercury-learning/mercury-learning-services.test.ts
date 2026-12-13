import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MercuryRpcError } from '../mercury/mercury-native-connection'
import { MercuryRuntimeUnavailableError } from '../mercury/mercury-owner-lease'
import { mercuryProfileKey, type MercuryProfileRef } from '../mercury/mercury-profile-store'
import { mercuryLearningTools } from './mercury-learning-grant'
import type { MercuryLearningOwner, MercuryLearningOwners } from './mercury-learning-owners'
import { MercuryLearningRefusal } from './mercury-learning-refusal'
import { MercuryLearningSettings } from './mercury-learning-settings'
import { MercuryMemoryService } from './mercury-memory-service'
import { mercurySkillFilesDigest } from './mercury-skill-bundle'
import { MercurySkillShareJournal } from './mercury-skill-share-journal'
import { MercurySkillService } from './mercury-skill-service'

type Handler = (params: Record<string, unknown>) => Record<string, unknown>

const AVATAR: MercuryProfileRef = { executionHostId: 'host', quirkyProfileId: 'p', role: 'avatar' }
const BOT: MercuryProfileRef = {
  executionHostId: 'host',
  quirkyProfileId: 'p',
  role: 'bot',
  botId: 'bot-1'
}

const MANAGED_METHODS = [
  'memory.notes.list',
  'memory.notes.add',
  'memory.notes.correct',
  'memory.notes.forget',
  'memory.notes.export',
  'projects.list',
  'config.get',
  'config.set',
  'memory.providers',
  'skill.review.list',
  'skill.review.get',
  'skill.review.approve',
  'skill.review.reject',
  'skill.learning.graph',
  'skill.rollback',
  'skill.export',
  'skill.import',
  'slash.exec'
]

/** An owner per profile key, each answering only from its own handlers, as independent owners do. */
class FakeOwners implements MercuryLearningOwners {
  readonly calls: { profileKey: string; method: string; params: Record<string, unknown> }[] = []
  readonly handlers = new Map<string, Map<string, Handler>>()
  capabilities = new Set(['memory-notes-v1', 'skill-transfer-v1'])
  methods = new Set(MANAGED_METHODS)
  refused = new Set(['reliquary_memory', 'unmetered_skill_drafting'])
  down = false

  on(ref: MercuryProfileRef, method: string, handler: Handler): void {
    const key = mercuryProfileKey(ref)
    const table = this.handlers.get(key) ?? new Map<string, Handler>()
    table.set(method, handler)
    this.handlers.set(key, table)
  }

  async use<T>(
    ref: MercuryProfileRef,
    run: (owner: MercuryLearningOwner) => Promise<T>
  ): Promise<T> {
    if (this.down) {
      throw new MercuryRuntimeUnavailableError('start-failed', 'Mercury did not start.')
    }
    const profileKey = mercuryProfileKey(ref)
    return run({
      offers: { capabilities: this.capabilities, methods: this.methods, refused: this.refused },
      bindsSessions: true,
      request: async (method, params) => {
        this.calls.push({ profileKey, method, params })
        const handler = this.handlers.get(profileKey)?.get(method)
        if (!handler) {
          throw new MercuryRpcError(method, -32601, 'method_not_found', {})
        }
        return handler(params)
      }
    })
  }
}

let root: string
let owners: FakeOwners
// each revocation, with the tools the profile's next bind would get at that moment
let revoked: { profileKey: string; reason: string; tools: string[] }[]

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'mercury-learning-'))
  owners = new FakeOwners()
  revoked = []
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function memory(): MercuryMemoryService {
  const settings = new MercuryLearningSettings(root)
  return new MercuryMemoryService({
    owners,
    settings,
    revokeGrants: async (ref, reason) => {
      const profileKey = mercuryProfileKey(ref)
      const tools = mercuryLearningTools(settings.optInsNow(profileKey)).map((tool) => tool.name)
      revoked.push({ profileKey, reason, tools })
    }
  })
}

function skills(): MercurySkillService {
  return new MercurySkillService({
    owners,
    journal: new MercurySkillShareJournal(root),
    now: () => 1_000
  })
}

describe('what a profile can do with memory and skills', () => {
  beforeEach(() => {
    owners.on(AVATAR, 'projects.list', () => ({ projects: [{ id: 'project-1', name: 'Site' }] }))
    owners.on(AVATAR, 'config.get', () => ({ value: true }))
  })

  it('labels each feature the managed build leaves out or that would spend unattended', async () => {
    const status = await memory().status(AVATAR)
    expect(status.features.notes).toEqual({ available: true })
    expect(status.features.embedding).toEqual({ available: false, reason: 'managed-build' })
    expect(status.features['background-processing']).toEqual({
      available: false,
      reason: 'managed-build'
    })
    expect(status.features['slash-learn']).toEqual({ available: false, reason: 'managed-build' })
    expect(status.recall).toEqual({ memory: true, user: true })
    expect(status.projects).toEqual([{ id: 'project-1', name: 'Site' }])
  })

  it('keeps every opt-in off until you turn it on, and keeps it across a restart', async () => {
    const before = await memory().status(AVATAR)
    expect(before.optIns).toEqual({ noteWrites: false, skillDrafts: false, skillUse: false })
    expect(before.features['note-writes']).toEqual({ available: false, reason: 'not-opted-in' })
    await memory().setOptIn(AVATAR, 'noteWrites', true)
    const restarted = new MercuryLearningSettings(root)
    expect(restarted.optInsNow(mercuryProfileKey(AVATAR))).toEqual({
      noteWrites: true,
      skillDrafts: false,
      skillUse: false
    })
    expect(restarted.optInsNow(mercuryProfileKey(BOT)).noteWrites).toBe(false)
  })

  it('takes a tool back from open chats when you turn it off, after the setting narrows', async () => {
    await memory().setOptIn(AVATAR, 'noteWrites', true)
    await memory().setOptIn(AVATAR, 'skillUse', true)
    expect(revoked).toEqual([])
    await memory().setOptIn(AVATAR, 'noteWrites', false)
    expect(revoked).toEqual([
      { profileKey: mercuryProfileKey(AVATAR), reason: 'learning_opt_out', tools: ['skill_view'] }
    ])
  })

  it('rebinds open chats after recall changes, since the owner drops bindings on a config change', async () => {
    owners.on(AVATAR, 'config.set', () => ({}))
    await memory().setRecall(AVATAR, false)
    expect(owners.calls.map((call) => call.params)).toEqual([
      { key: 'memory_enabled', value: false },
      { key: 'user_profile_enabled', value: false }
    ])
    expect(revoked).toEqual([
      { profileKey: mercuryProfileKey(AVATAR), reason: 'recall_changed', tools: [] }
    ])
  })

  it('reads an owner without the contracts as unsupported, with no fallback', async () => {
    owners.capabilities = new Set()
    const status = await memory().status(AVATAR)
    expect(status.features.notes).toEqual({ available: false, reason: 'gateway-unsupported' })
    expect(status.features['skill-transfer']).toEqual({
      available: false,
      reason: 'gateway-unsupported'
    })
    await expect(memory().list(AVATAR, { target: 'memory' })).rejects.toMatchObject({
      code: 'unsupported'
    })
    expect(owners.calls.some((call) => call.method === 'memory.notes.list')).toBe(false)
  })

  it('reads an owner that cannot start as unavailable throughout', async () => {
    owners.down = true
    const status = await memory().status(AVATAR)
    expect(Object.values(status.features).every((state) => !state.available)).toBe(true)
    expect(status.features.notes).toEqual({ available: false, reason: 'owner-unavailable' })
  })
})

describe('notes', () => {
  it('names the revision it saw, and a moved file is refused as stale', async () => {
    owners.on(AVATAR, 'memory.notes.correct', (params) => {
      if (params.expected_revision !== 2) {
        throw new MercuryRpcError('memory.notes.correct', 4001, 'stale_note', {})
      }
      return {
        entry: { id: 'sha256:b', text: params.text, origin: 'host' },
        replaced: 'sha256:a',
        revision: 3
      }
    })
    const scope = { target: 'user' } as const
    await expect(memory().correct(AVATAR, scope, 'sha256:a', 1, 'navy')).rejects.toMatchObject({
      code: 'stale'
    })
    const corrected = await memory().correct(AVATAR, scope, 'sha256:a', 2, 'navy')
    expect(corrected.revision).toBe(3)
    expect(owners.calls.at(-1)?.params).toEqual({
      target: 'user',
      entry_id: 'sha256:a',
      expected_revision: 2,
      text: 'navy'
    })
  })

  it('asks only the profile it names, so another bot never reads these notes', async () => {
    owners.on(AVATAR, 'memory.notes.list', () => ({
      target: 'user',
      project_id: null,
      revision: 1,
      entries: [{ id: 'sha256:a', text: 'Prefers teal', origin: 'agent', session_id: 's-1' }]
    }))
    expect((await memory().list(AVATAR, { target: 'user' })).entries[0]).toMatchObject({
      text: 'Prefers teal',
      origin: 'agent',
      sessionId: 's-1'
    })
    await expect(memory().list(BOT, { target: 'user' })).rejects.toBeInstanceOf(
      MercuryLearningRefusal
    )
  })

  it('reports what forgetting removed and the copies it cannot reach', async () => {
    owners.on(AVATAR, 'memory.notes.forget', () => ({
      forgotten: true,
      backups_removed: 1,
      revision: 4,
      retained: ['session_transcripts', 'native_profile_backups']
    }))
    const result = await memory().forget(
      AVATAR,
      { target: 'project', projectId: 'project-1' },
      'sha256:a',
      3
    )
    expect(result).toEqual({
      revision: 4,
      backupsRemoved: 1,
      retained: ['session_transcripts', 'native_profile_backups']
    })
    expect(owners.calls.at(-1)?.params).toMatchObject({
      target: 'project',
      project_id: 'project-1'
    })
  })
})

const SKILL_MD = '---\nname: deploy\ndescription: Ship the site\n---\nRun the checklist.\n'

function exportOf(files: Record<string, string>, revision: number): Record<string, unknown> {
  return {
    format: 'mercury-skill-v1',
    name: 'deploy',
    description: 'Ship the site',
    files,
    files_digest: mercurySkillFilesDigest('deploy', 'Ship the site', files),
    provenance: { source_revision: revision },
    transcript: 'never passed on',
    grants: ['terminal']
  }
}

describe('sharing a reviewed skill between independent owners', () => {
  beforeEach(() => {
    owners.on(AVATAR, 'skill.export', (params) => {
      if (params.expected_revision !== 2) {
        throw new MercuryRpcError('skill.export', 4001, 'stale_skill_revision', {})
      }
      return exportOf({ 'SKILL.md': SKILL_MD }, 2)
    })
    owners.on(BOT, 'skill.learning.graph', () => ({ skills: [] }))
    owners.on(BOT, 'skill.import', () => ({
      status: 'pending',
      review: { id: 'review-9', revision: 'r1', status: 'pending', skills: ['deploy'] }
    }))
  })

  it('passes on only the skill files, as a pending review the destination approves itself', async () => {
    const review = await skills().share(AVATAR, BOT, 'deploy', 2)
    expect(review).toMatchObject({ id: 'review-9', status: 'pending' })
    const imported = owners.calls.find((call) => call.method === 'skill.import')
    expect(imported?.profileKey).toBe(mercuryProfileKey(BOT))
    expect(imported?.params.expected_revision).toBeNull()
    expect(Object.keys(imported?.params.payload ?? {}).sort()).toEqual([
      'description',
      'files',
      'files_digest',
      'format',
      'name',
      'provenance'
    ])
    expect(owners.calls.some((call) => call.method.startsWith('skill.review.approve'))).toBe(false)
    const journal = await readFile(join(root, 'skill-shares.jsonl'), 'utf8')
    expect(JSON.parse(journal)).toMatchObject({
      sourceProfileKey: mercuryProfileKey(AVATAR),
      destinationProfileKey: mercuryProfileKey(BOT),
      sourceRevision: 2,
      reviewId: 'review-9'
    })
  })

  it('shares the same revision under the same request id, so a retry finds the first review', async () => {
    await skills().share(AVATAR, BOT, 'deploy', 2)
    await skills().share(AVATAR, BOT, 'deploy', 2)
    const ids = owners.calls
      .filter((call) => call.method === 'skill.import')
      .map((call) => call.params.request_id)
    expect(new Set(ids).size).toBe(1)
  })

  it('refuses a revision that moved since you reviewed it', async () => {
    await expect(skills().share(AVATAR, BOT, 'deploy', 1)).rejects.toMatchObject({ code: 'stale' })
    expect(owners.calls.some((call) => call.method === 'skill.import')).toBe(false)
  })

  it('refuses files that do not match their digest, or that carry a credential or a grant', async () => {
    const unsafe: Record<string, string>[] = [
      { 'SKILL.md': `${SKILL_MD}token sk-ant-${'a'.repeat(24)}\n` },
      { 'SKILL.md': SKILL_MD.replace('---\nRun', 'allowed-tools: terminal\n---\nRun') },
      { 'SKILL.md': SKILL_MD, 'scripts/run.sh': '#!/bin/sh\necho hi\n' }
    ]
    for (const files of unsafe) {
      owners.on(AVATAR, 'skill.export', () => exportOf(files, 2))
      await expect(skills().share(AVATAR, BOT, 'deploy', 2)).rejects.toMatchObject({
        code: 'refused'
      })
    }
    owners.on(AVATAR, 'skill.export', () => ({
      ...exportOf({ 'SKILL.md': SKILL_MD }, 2),
      files: { 'SKILL.md': `${SKILL_MD}changed on the way\n` }
    }))
    await expect(skills().share(AVATAR, BOT, 'deploy', 2)).rejects.toMatchObject({
      code: 'refused'
    })
    expect(owners.calls.some((call) => call.method === 'skill.import')).toBe(false)
  })
})

describe('editing a pending review', () => {
  it('proposes the edit as a replacement fenced to the skill’s current revision', async () => {
    owners.on(AVATAR, 'skill.review.get', () => ({
      id: 'review-1',
      revision: 'r1',
      status: 'pending',
      skills: ['deploy'],
      stale: false,
      changes: [
        {
          name: 'deploy',
          base_revision: 2,
          current_revision: 2,
          archived: false,
          changed_files: [{ path: 'SKILL.md', before: SKILL_MD, after: `${SKILL_MD}Then tag.\n` }]
        }
      ]
    }))
    owners.on(AVATAR, 'skill.export', () =>
      exportOf({ 'SKILL.md': SKILL_MD, 'references/notes.md': 'Keep me.\n' }, 2)
    )
    owners.on(AVATAR, 'skill.import', () => ({
      status: 'pending',
      review: { id: 'review-2', revision: 'r1', status: 'pending', skills: ['deploy'] }
    }))
    const replacement = await skills().edit(AVATAR, 'review-1', [
      { action: 'put', path: 'SKILL.md', content: `${SKILL_MD}Then tag and announce.\n` }
    ])
    expect(replacement.id).toBe('review-2')
    const imported = owners.calls.find((call) => call.method === 'skill.import')?.params
    expect(imported?.expected_revision).toBe(2)
    const payload = imported?.payload
    expect(payload).toMatchObject({
      files: {
        'SKILL.md': `${SKILL_MD}Then tag and announce.\n`,
        'references/notes.md': 'Keep me.\n'
      }
    })
    expect(owners.calls.some((call) => call.method === 'skill.review.approve')).toBe(false)
  })
})

describe('the tools learning can add to a chat', () => {
  it('adds exactly what you opted into, and nothing a skill or note asked for', () => {
    expect(
      mercuryLearningTools({ noteWrites: false, skillDrafts: false, skillUse: false })
    ).toEqual([])
    const all = mercuryLearningTools({ noteWrites: true, skillDrafts: true, skillUse: true })
    expect(all.map((tool) => `${tool.source}:${tool.name}`)).toEqual([
      'memory:memory',
      'builtin:skill_manage',
      'builtin:skill_view'
    ])
    expect(all.every((tool) => tool.required === false)).toBe(true)
    expect(all.some((tool) => tool.name === 'terminal' || tool.source.startsWith('mcp:'))).toBe(
      false
    )
  })
})

describe('reviewing and restoring', () => {
  it('shows requested tool access and non-text files, and approves only the revision read', async () => {
    owners.on(AVATAR, 'skill.review.get', () => ({
      id: 'review-3',
      revision: 'r7',
      status: 'pending',
      skills: ['deploy'],
      stale: true,
      origin: 'refined',
      session_id: 'chat-7',
      changes: [
        {
          name: 'deploy',
          base_revision: 1,
          current_revision: 2,
          changed_files: [
            {
              path: 'SKILL.md',
              before: null,
              after: SKILL_MD.replace('---\nRun', 'tools: terminal\n---\nRun')
            },
            { path: 'scripts/run.py', before: null, after: 'print(1)\n' }
          ]
        }
      ]
    }))
    owners.on(AVATAR, 'skill.review.approve', () => {
      throw new MercuryRpcError('skill.review.approve', 4001, 'stale_skill_revision', {})
    })
    const review = await skills().get(AVATAR, 'review-3')
    expect([review.stale, review.origin, review.sessionId]).toEqual([true, 'refined', 'chat-7'])
    expect(review.changes[0]?.requestedTools).toEqual(['tools: terminal'])
    expect(review.changes[0]?.files.map((file) => file.executable)).toEqual([false, true])
    expect(review.sharedFrom).toBeNull()
    await expect(skills().decide(AVATAR, 'review-3', review.revision, true)).rejects.toMatchObject({
      code: 'stale'
    })
    expect(owners.calls.at(-1)?.params).toEqual({
      proposal_id: 'review-3',
      expected_revision: 'r7'
    })
  })

  it('reads history from the learning graph and restores through a new review', async () => {
    owners.on(AVATAR, 'skill.learning.graph', () => ({
      skills: [
        { source: 'installed', name: 'deploy', revision: 'x' },
        {
          source: 'managed',
          name: 'deploy',
          revision: '2',
          origin: 'agent_authored',
          revisions: [
            {
              revision: '1',
              preceding_revision: null,
              action: 'create',
              origin: 'agent_authored',
              changed_ms: 5,
              review_id: 'review-1'
            },
            {
              revision: '2',
              preceding_revision: '1',
              action: 'edit',
              origin: 'imported',
              changed_ms: 9,
              review_id: 'review-2'
            }
          ]
        }
      ]
    }))
    owners.on(AVATAR, 'skill.rollback', () => ({
      id: 'review-4',
      revision: 'r1',
      status: 'pending',
      skills: ['deploy']
    }))
    const history = await skills().history(AVATAR, 'deploy')
    expect(history.current).toBe(2)
    expect(history.revisions.map((entry) => [entry.revision, entry.origin])).toEqual([
      [1, 'agent_authored'],
      [2, 'imported']
    ])
    expect(await skills().restore(AVATAR, 'deploy', 1)).toMatchObject({ status: 'pending' })
  })
})
