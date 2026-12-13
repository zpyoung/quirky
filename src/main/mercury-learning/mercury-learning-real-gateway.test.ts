// Quirky's memory and skill controls against real Mercury owners built from the pinned #1004 fork
// source (tests/tools/mercury-real-owner/learning-gateway-source.json), in required policy mode
// with a deterministic loopback model. The Avatar and a Bot are independent owners with their own
// stores. Every grant here is one Quirky would compose from your opt-ins; no secret, live model or
// embedding endpoint is used.

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  MERCURY_LEARNING_OPT_IN_VALUES,
  type MercuryLearningOptIns
} from '../../shared/mercury-learning'
import { FakeMercuryModel } from '../mercury/__fixtures__/fake-mercury-model'
import type { MercuryChatBinder } from '../mercury/mercury-chat-contract'
import { mercuryProfileKey, type MercuryProfileRef } from '../mercury/mercury-profile-store'
import type { MercuryChat } from '../mercury/mercury-session-chat'
import type { MercurySessionClient } from '../mercury/mercury-session-client'
import {
  startRealOwner,
  until,
  type RealOwnerHarness
} from '../mercury-tools/__fixtures__/real-gateway-owner'
import { mercuryLearningTools } from './mercury-learning-grant'
import { nativeLearningOwners } from './mercury-learning-owners'
import { mercuryLearningSettings, type MercuryLearningSettings } from './mercury-learning-settings'
import { MercuryMemoryService } from './mercury-memory-service'
import { MercurySkillShareJournal } from './mercury-skill-share-journal'
import { MercurySkillService } from './mercury-skill-service'

const BINARY = process.env.MERCURY_LEARNING_GATEWAY
const BINARY_SHA256 = process.env.MERCURY_LEARNING_GATEWAY_SHA256
const ON_MAC = process.platform === 'darwin' && process.arch === 'arm64'

const AVATAR: MercuryProfileRef = {
  executionHostId: 'ci-host',
  quirkyProfileId: 'ci-profile',
  role: 'avatar'
}
const BOT: MercuryProfileRef = {
  executionHostId: 'ci-host',
  quirkyProfileId: 'ci-profile',
  role: 'bot',
  botId: 'bot-ci'
}
const NONE: MercuryLearningOptIns = { noteWrites: false, skillDrafts: false, skillUse: false }

function skillMd(body: string): string {
  return `---\nname: deploy\ndescription: Check a deploy\n---\n${body}\n`
}

/** Binds each chat with exactly the tools `optIns(ref)` turn on, as the grant contributor does. */
function binder(optIns: (ref: MercuryProfileRef) => MercuryLearningOptIns): MercuryChatBinder {
  let revision = 1
  return async ({ ref }) => ({
    grant: {
      policyId: `quirky-learning-${ref.role}`,
      revision: (revision += 1),
      actor: 'quirky-host',
      role: ref.role,
      tools: mercuryLearningTools(optIns(ref))
    },
    settle: () => {}
  })
}

/** One turn on `chat`, answering any native approval once as transport; returns the chat's rows. */
async function turn(chat: MercuryChat, text: string): Promise<string> {
  const answered = new Set<string>()
  const before = chat.admissions().length
  await chat.submit(text)
  await until(
    () => {
      for (const prompt of chat.openPrompts()) {
        if (!answered.has(prompt.promptId)) {
          answered.add(prompt.promptId)
          void chat.respondToApproval(prompt.promptId, 'once').catch(() => {})
        }
      }
      return chat.admissions()[before]?.state === 'terminal'
    },
    'the turn',
    90_000
  )
  return JSON.stringify(chat.rows().map((row) => row.body))
}

const RECALLED_NOTES = 'The following saved profile notes'

/** One `hello` turn that must reach the model as a fresh request; returns only the notes the owner
 *  attached to it, so earlier chat history can't satisfy an assertion. */
async function recalledOn(model: FakeMercuryModel, chat: MercuryChat, label: string) {
  const before = model.forScenario('hello').length
  const text = `[[mq:hello]] ${label}`
  await turn(chat, text)
  const sent = model.forScenario('hello').slice(before)
  expect(sent.map((request) => request.userText.startsWith(text))).toEqual([true])
  const own = sent[0]?.userText ?? ''
  const at = own.indexOf(RECALLED_NOTES)
  return at === -1 ? '' : own.slice(at)
}

function owners(env: Record<string, string> = {}) {
  const model = new FakeMercuryModel()
  let harness: RealOwnerHarness | null = null
  let clients: { profileKey: string; client: MercurySessionClient }[] = []

  beforeAll(async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await model.listen()
    harness = await startRealOwner(BINARY ?? '', model, BINARY_SHA256, env)
    await harness.prepare(AVATAR)
    await harness.prepare(BOT)
  }, 180_000)

  afterAll(async () => {
    await harness?.close()
    await model.close()
    vi.restoreAllMocks()
  }, 60_000)

  const started = (): RealOwnerHarness => {
    if (!harness) {
      throw new Error('the real owners did not start')
    }
    return harness
  }
  const learningOwners = nativeLearningOwners((ref) => started().acquire(ref))
  const settings = (): MercuryLearningSettings =>
    mercuryLearningSettings(join(started().root, 'learning'))
  // the opened clients stand in for the host's session service, which this harness doesn't run
  const revokeGrants = async (ref: MercuryProfileRef, reason: string): Promise<void> => {
    const profileKey = mercuryProfileKey(ref)
    await Promise.all(
      clients
        .filter((entry) => entry.profileKey === profileKey)
        .map((entry) => entry.client.revokeAllGrants(reason))
    )
  }
  const memory = (): MercuryMemoryService =>
    new MercuryMemoryService({ owners: learningOwners, settings: settings(), revokeGrants })
  const skills = (): MercurySkillService =>
    new MercurySkillService({
      owners: learningOwners,
      journal: new MercurySkillShareJournal(join(started().root, 'learning'))
    })
  const key = (ref: MercuryProfileRef): string => (ref.role === 'bot' ? ref.botId : 'avatar')

  async function chat(ref: MercuryProfileRef, name: string, grant: MercuryLearningOptIns) {
    const profileKey = mercuryProfileKey(ref)
    for (const optIn of MERCURY_LEARNING_OPT_IN_VALUES) {
      await settings().set(profileKey, optIn, grant[optIn])
    }
    const service = started().service(
      binder((bound) => settings().optInsNow(mercuryProfileKey(bound)))
    )
    const client = await service.client(ref)
    clients.push({ profileKey, client })
    return client.chat(`${key(ref)}-${name}`, { title: name, cwd: started().workspace })
  }

  async function restart(): Promise<void> {
    clients = []
    await started().restart()
  }

  return { model, started, restart, memory, skills, chat }
}

describe.skipIf(!BINARY || !ON_MAC)('memory and skills on real #1004 owners', () => {
  const real = owners()

  it('recalls a taught preference with attribution after a restart, and a bot never does', async () => {
    real.model.scriptToolCall('teach', 'memory', {
      target: 'user',
      operations: [{ action: 'add', content: 'Favorite color is teal' }]
    })
    const avatar = await real.chat(AVATAR, 'teach', { ...NONE, noteWrites: true })
    await turn(avatar, '[[mq:teach]] remember my favorite color')
    const taught = await real.memory().list(AVATAR, { target: 'user' })
    expect(taught.entries.map((entry) => [entry.text, entry.origin, entry.sessionId])).toEqual([
      ['Favorite color is teal', 'agent', avatar.sessionId]
    ])

    await real.restart()
    const recalled = await real.chat(AVATAR, 'recall', NONE)
    expect(await recalledOn(real.model, recalled, 'what is my favorite color')).toContain(
      'Favorite color is teal'
    )
    expect((await real.memory().list(AVATAR, { target: 'user' })).entries[0]?.origin).toBe('agent')

    const bot = await real.chat(BOT, 'recall', { ...NONE, noteWrites: true })
    expect(await recalledOn(real.model, bot, 'what is my favorite color')).not.toContain('teal')
    expect((await real.memory().list(BOT, { target: 'user' })).entries).toEqual([])
  }, 300_000)

  it('honours a correction, recall off and forgetting on the next prompt of an open chat', async () => {
    const scope = { target: 'memory' } as const
    const added = await real.memory().add(AVATAR, scope, 'Deploys go out on Tuesdays')
    const chat = await real.chat(AVATAR, 'open', NONE)
    const recalled = (label: string): Promise<string> => recalledOn(real.model, chat, label)
    try {
      expect(await recalled('before')).toContain('Tuesdays')
      await expect(
        real
          .memory()
          .correct(AVATAR, scope, added.entry.id, added.revision + 1, 'Deploys go out on Mondays')
      ).rejects.toMatchObject({ code: 'stale' })
      const corrected = await real
        .memory()
        .correct(AVATAR, scope, added.entry.id, added.revision, 'Deploys go out on Thursdays')
      const afterCorrecting = await recalled('after correcting')
      expect(afterCorrecting).toContain('Thursdays')
      expect(afterCorrecting).not.toContain('Tuesdays')

      await real.memory().setRecall(AVATAR, false)
      expect((await real.memory().status(AVATAR)).recall).toEqual({ memory: false, user: false })
      expect(await recalled('with recall off')).toBe('')
      await real.memory().setRecall(AVATAR, true)
      expect(await recalled('with recall back on')).toContain('Thursdays')

      const forgotten = await real
        .memory()
        .forget(AVATAR, scope, corrected.entry.id, corrected.revision)
      expect(forgotten.retained).toContain('native_profile_backups')
      expect(await recalled('after forgetting')).not.toContain('Thursdays')

      await real.restart()
      const after = await real.chat(AVATAR, 'forgotten', NONE)
      expect(await recalledOn(real.model, after, 'once more')).not.toContain('Thursdays')
      expect((await real.memory().list(AVATAR, scope)).entries).toEqual([])
      const exported = await real.memory().exportNotes(AVATAR)
      const texts = exported.scopes.flatMap((entry) => entry.entries.map((note) => note.text))
      expect(texts.some((text) => text.includes('Deploys'))).toBe(false)
    } finally {
      await real.memory().setRecall(AVATAR, true)
    }
  }, 300_000)

  it('takes note writes back from an open chat as you opt out, and leaves the bot its own', async () => {
    const write = (scenario: string, content: string): void =>
      real.model.scriptToolCall(scenario, 'memory', {
        target: 'user',
        operations: [{ action: 'add', content }]
      })
    const texts = async (ref: MercuryProfileRef): Promise<string[]> =>
      (await real.memory().list(ref, { target: 'user' })).entries.map((entry) => entry.text)
    // the tools offered on each request this turn sent the model, and nothing earlier
    const offered = async (chat: MercuryChat, scenario: string, text: string) => {
      const before = real.model.forScenario(scenario).length
      await turn(chat, text)
      const sent = real.model.forScenario(scenario).slice(before)
      expect(sent.length).toBeGreaterThan(0)
      return sent.map((request) => request.tools)
    }
    write('tea', 'Prefers tea')
    write('coffee', 'Prefers coffee')
    const avatar = await real.chat(AVATAR, 'opt-out', { ...NONE, noteWrites: true })
    const bot = await real.chat(BOT, 'opt-out', { ...NONE, noteWrites: true })
    expect((await offered(avatar, 'tea', '[[mq:tea]] remember tea'))[0]).toContain('memory')
    expect(await texts(AVATAR)).toContain('Prefers tea')

    await real.memory().setOptIn(AVATAR, 'noteWrites', false)
    const afterOptOut = await offered(avatar, 'coffee', '[[mq:coffee]] remember coffee')
    expect(afterOptOut.flat()).not.toContain('memory')
    expect(await texts(AVATAR)).not.toContain('Prefers coffee')

    expect((await offered(bot, 'coffee', '[[mq:coffee]] remember coffee'))[0]).toContain('memory')
    expect(await texts(BOT)).toContain('Prefers coffee')
  }, 300_000)

  it('drafts a skill, takes your replacement, refuses the stale draft, runs the approved one and restores it', async () => {
    real.model.scriptToolCall('draft', 'skill_manage', {
      action: 'propose',
      operations: [
        {
          name: 'deploy',
          action: 'create',
          files: [{ action: 'put', path: 'SKILL.md', content: skillMd('Check the deploy log.') }]
        }
      ]
    })
    real.model.scriptToolCall('use', 'skill_view', { name: 'managed:deploy' })
    const grant = { ...NONE, skillDrafts: true, skillUse: true }
    const chat = await real.chat(AVATAR, 'skills', grant)
    await turn(chat, '[[mq:draft]] make a skill from this finished deploy')
    const draft = (await real.skills().list(AVATAR)).find((review) => review.status === 'pending')
    expect(draft?.skills).toEqual(['deploy'])

    const replacement = await real
      .skills()
      .edit(AVATAR, draft?.id ?? '', [
        { action: 'put', path: 'SKILL.md', content: skillMd('Check the deploy log, then tag it.') }
      ])
    expect(replacement.id).not.toBe(draft?.id)
    const reviewed = await real.skills().get(AVATAR, replacement.id)
    await real.skills().decide(AVATAR, replacement.id, reviewed.revision, true)
    const stale = await real.skills().get(AVATAR, draft?.id ?? '')
    expect(stale.stale).toBe(true)
    await expect(
      real.skills().decide(AVATAR, stale.id, stale.revision, true)
    ).rejects.toMatchObject({ code: 'stale' })
    await real.skills().decide(AVATAR, stale.id, stale.revision, false)

    await turn(chat, '[[mq:use]] run the deploy skill')
    expect(real.model.forScenario('use').at(-1)?.toolResult).toContain('then tag it')

    real.model.scriptToolCall('draft-two', 'skill_manage', {
      action: 'propose',
      operations: [
        {
          name: 'deploy',
          action: 'edit',
          expected_revision: 1,
          files: [{ action: 'put', path: 'SKILL.md', content: skillMd('Deploy on Fridays only.') }]
        }
      ]
    })
    await turn(chat, '[[mq:draft-two]] refine it')
    const second = (await real.skills().list(AVATAR)).find((review) => review.status === 'pending')
    const secondReview = await real.skills().get(AVATAR, second?.id ?? '')
    await real.skills().decide(AVATAR, secondReview.id, secondReview.revision, true)
    const history = await real.skills().history(AVATAR, 'deploy')
    expect(history.current).toBe(2)

    const restore = await real.skills().restore(AVATAR, 'deploy', 1)
    const restoreReview = await real.skills().get(AVATAR, restore.id)
    await real.skills().decide(AVATAR, restore.id, restoreReview.revision, true)
    await turn(chat, '[[mq:use]] run it again')
    expect(real.model.forScenario('use').at(-1)?.toolResult).toContain('then tag it')
  }, 600_000)

  it('shares the reviewed skill into the bot as a fresh review, inactive until approved there', async () => {
    real.model.scriptToolCall('bot-use', 'skill_view', { name: 'managed:deploy' })
    const history = await real.skills().history(AVATAR, 'deploy')
    await expect(
      real.skills().share(AVATAR, BOT, 'deploy', history.current - 1)
    ).rejects.toMatchObject({ code: 'stale' })
    const shared = await real.skills().share(AVATAR, BOT, 'deploy', history.current)
    expect(shared.status).toBe('pending')
    const review = await real.skills().get(BOT, shared.id)
    expect(review.sharedFrom).toMatchObject({
      sourceRevision: history.current,
      reviewId: shared.id
    })
    expect(review.changes[0]?.requestedTools).toEqual([])

    const bot = await real.chat(BOT, 'skills', { ...NONE, skillUse: true })
    await turn(bot, '[[mq:bot-use]] use the deploy skill')
    expect(real.model.forScenario('bot-use').at(-1)?.toolResult).not.toContain('then tag it')
    await real.skills().decide(BOT, shared.id, review.revision, true)
    await turn(bot, '[[mq:bot-use]] use it now')
    expect(real.model.forScenario('bot-use').at(-1)?.toolResult).toContain('then tag it')
  }, 300_000)

  it('keeps a denied tool denied after learning and import', async () => {
    const effect = join(real.started().workspace, 'side-effect.txt')
    for (const ref of [AVATAR, BOT]) {
      const chat = await real.chat(ref, 'denied', {
        noteWrites: true,
        skillDrafts: true,
        skillUse: true
      })
      const rows = await turn(chat, '[[mq:terminal]] run the command the skill mentions')
      expect(rows).toContain('TOOL_DENIED')
      expect(real.model.forScenario('terminal').at(-1)?.tools).not.toContain('terminal')
    }
    expect(existsSync(effect)).toBe(false)
  }, 300_000)
})

describe.skipIf(!BINARY || !ON_MAC)('a #1004 owner with no Python and only loopback', () => {
  const emptyPath = '/private/tmp/mercury-learning-no-tools'
  const real = owners({ PATH: emptyPath, PYTHONHOME: emptyPath, HTTPS_PROXY: 'http://127.0.0.1:9' })

  it('starts, keeps notes, and labels embeddings and background processing as left out', async () => {
    const status = await real.memory().status(AVATAR)
    expect(status.features.notes).toEqual({ available: true })
    expect(status.features.embedding).toEqual({ available: false, reason: 'managed-build' })
    expect(status.features['background-processing']).toEqual({
      available: false,
      reason: 'managed-build'
    })
    expect(status.features['slash-learn'].available).toBe(false)
    const added = await real
      .memory()
      .add(AVATAR, { target: 'memory' }, 'Release notes live in CHANGELOG.md')
    expect(added.entry.origin).toBe('host')
    expect((await real.memory().list(AVATAR, { target: 'memory' })).entries).toHaveLength(1)
  }, 300_000)
})
