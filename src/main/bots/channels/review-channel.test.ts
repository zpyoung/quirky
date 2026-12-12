import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { snapshotFromPR } from '../../../shared/bots/bot-pr-events'
import type { BotReviewIdentity } from '../../../shared/bots/bot-review'
import type { BotDefinition } from '../../../shared/bots/bot-types'
import type { PRInfo } from '../../../shared/github/pull-request-types'
import type { Repo } from '../../../shared/repo-types'
import { toolFreeProfile } from '../../avatar/avatar-engine-launch'
import type {
  AuthoredReview,
  AuthoredReviewPage
} from '../../source-control/authored-review-observation'
import { BotDatabase } from '../bot-database'
import { BotRuntime, type BotChatLauncher } from '../bot-runtime'
import { BotStore } from '../bot-store'
import { BotPRChannel } from '../pr/bot-pr-channel'
import { BotReviewChannel } from './review-channel'
import {
  botReviewRepository,
  type identifyBotReviewSource,
  type readAuthoredReviews
} from './review-repositories'

const remoteUrl = 'https://gitlab.example.test/team/project.git'
const repo: Repo = {
  id: 'local-1',
  path: '/registered-without-worktrees',
  displayName: 'App',
  badgeColor: '',
  addedAt: 0,
  kind: 'git',
  gitRemoteIdentity: {
    canonicalKey: 'gitlab.example.test/team/project',
    remoteName: 'origin',
    remoteUrl
  }
}
const head = 'a'.repeat(40)
const review: AuthoredReview = {
  number: 5,
  state: 'draft',
  head,
  checks: 'red',
  conflict: false,
  changesRequested: null
}
const identity: BotReviewIdentity = {
  provider: 'gitlab',
  host: 'gitlab.example.test',
  projectId: '80',
  accountId: '10'
}
const page: AuthoredReviewPage = {
  ...identity,
  project: 'team/project',
  reviews: [review],
  next: null
}
const githubIdentity: BotReviewIdentity = {
  provider: 'github',
  host: 'github.com',
  projectId: '42',
  accountId: '7'
}
const githubReview: AuthoredReview = {
  number: 812,
  state: 'open',
  head,
  checks: 'red',
  conflict: false,
  changesRequested: false
}
const githubPage: AuthoredReviewPage = {
  ...githubIdentity,
  project: 'acme/app',
  reviews: [githubReview],
  next: null
}
const bot: BotDefinition = {
  id: 'watcher',
  name: 'Watcher',
  instructions: 'Do not include private notes.',
  channels: ['home'],
  schedule: null,
  template: null,
  model: null,
  paused: false,
  createdAt: 0,
  updatedAt: 0,
  deletedAt: null
}

let database: BotDatabase
let store: BotStore
let runtime: BotRuntime
let now: number
let repos: Repo[]
let sequence: number
let homePath: string
const launch = vi.fn<BotChatLauncher['launch']>()
const send = vi.fn<BotChatLauncher['send']>()
const read = vi.fn<typeof readAuthoredReviews>()
const identify = vi.fn<typeof identifyBotReviewSource>()
const warn = vi.fn<(message: string) => void>()

beforeEach(async () => {
  homePath = await mkdtemp(join(tmpdir(), 'quirky-review-bot-'))
  database = new BotDatabase(':memory:')
  now = 9_000_000
  repos = [repo]
  sequence = 0
  launch.mockReset().mockImplementation(async ({ beforePrompt }) => {
    beforePrompt?.()
    return { tabId: null }
  })
  send.mockReset().mockImplementation(async (_, __, beforeRun) => {
    beforeRun?.()
    return true
  })
  read.mockReset().mockResolvedValue(page)
  identify.mockReset().mockResolvedValue(identity)
  warn.mockReset()
  store = new BotStore(database, () => now)
  store.saveBot(bot)
  runtime = new BotRuntime({
    store,
    now: () => now,
    launcher: {
      ensureHome: async () => ({
        folderWorkspaceId: 'folder',
        workspaceKey: 'folder:folder',
        folderPath: homePath
      }),
      mintSessionId: () => `session-${++sequence}`,
      launch,
      send,
      close: async () => {},
      retireIdle: async () => {},
      lastReply: async () => null
    },
    avatar: {
      logUpdate: () => {},
      raise: async () => {},
      orphaned: () => {},
      isLive: async () => false,
      cancelAsks: () => {}
    },
    toolProfile: () => {
      throw new Error('Review chat cannot acquire bot tools')
    },
    toolFreeProfile,
    isBotHomeLocation: () => false
  })
})

afterEach(async () => {
  database.close()
  await rm(homePath, { recursive: true, force: true })
})

function selection(selected: Repo = repo) {
  const source = botReviewRepository(selected)
  if (source === null) {
    throw new Error('Fixture has no supported repository identity')
  }
  return source
}

async function configure(service: BotReviewChannel): Promise<void> {
  const result = await service.updateSource(bot.id, selection(), {})
  expect(result?.bot?.reviewSource).toMatchObject({ enrollment: identity })
}

function channel(): BotReviewChannel {
  return new BotReviewChannel({ runtime, repos: () => repos, identify, read, warn, now: () => now })
}

async function nextTick(service: BotReviewChannel): Promise<void> {
  now += 120_000
  await service.tick()
}

const basePR: PRInfo = {
  number: 812,
  title: 'Fix login',
  state: 'open',
  url: 'https://github.com/acme/app/pull/812',
  checksStatus: 'pending',
  updatedAt: '',
  mergeable: 'MERGEABLE',
  headSha: head,
  authorLogin: 'me'
}

function prInfo(overrides: PRInfo = basePR): PRInfo {
  return { ...basePR, ...overrides }
}

function prChannel(): BotPRChannel {
  return new BotPRChannel({ runtime, viewerLogin: async () => 'me', now: () => now })
}

async function ingestPR(service: BotPRChannel, info: PRInfo) {
  const snapshot = snapshotFromPR(info, true)
  if (snapshot === null) {
    throw new Error('bad PR fixture')
  }
  await service.ingest(snapshot, info)
}

function promptCount(text: string): number {
  const prompts: string[] = []
  for (const [call] of launch.mock.calls) {
    prompts.push(call.prompt)
  }
  for (const [, sent] of send.mock.calls) {
    prompts.push(sent)
  }
  return prompts.filter((prompt) => prompt.includes(text)).length
}

it('delivers changes once to only the configured bot; old hosts cannot reopen review sessions as owner chats', async () => {
  const service = channel()
  await configure(service)
  store.saveBot({ ...bot, id: 'not-configured' })
  await service.tick()
  const [chat] = store.listChats(bot.id)
  expect(chat).toMatchObject({ kind: 'review', sessionId: 'session-1' })
  expect(launch.mock.calls[0]?.[0].prompt).toContain('MR !5: opened; checks failed')
  expect(launch.mock.calls[0]?.[0].prompt).not.toContain(bot.instructions)
  expect(store.listChats('not-configured')).toEqual([])
  expect(runtime.roleOf('session-1')).toBeNull()
  expect(
    runtime.launchBinding().profileFor({
      sessionId: 'session-1',
      location: {
        workspaceId: 'folder',
        workspaceKind: 'folder'
      }
    })
  ).toMatchObject({ tools: [], mcpServers: {} })
  expect(
    database
      .connection()
      .prepare("SELECT id FROM all_bot_chats WHERE session_id = 'session-1'")
      .get()
  ).toBeUndefined()
  expect(store.listRetiredSessionIds()).toContain('session-1')

  const restarted = channel()
  await restarted.tick()
  read.mockResolvedValueOnce({ ...page, reviews: [{ ...review, checks: null, conflict: null }] })
  await nextTick(restarted)
  await nextTick(restarted)
  expect(send).not.toHaveBeenCalled()
  read.mockResolvedValueOnce({
    ...page,
    reviews: [{ ...review, checks: 'red', head: 'b'.repeat(40) }]
  })
  await nextTick(restarted)
  expect(send).toHaveBeenCalledExactlyOnceWith(
    'session-1',
    expect.stringContaining('MR !5: checks failed'),
    expect.any(Function)
  )
  expect(
    store.listActivity(chat.itemId ?? '').filter(({ kind }) => kind === 'review-event')
  ).toHaveLength(2)
})

it('does no work while unconfigured, serializes active polls, and discards a result after revocation', async () => {
  const service = channel()
  await service.tick()
  expect(read).not.toHaveBeenCalled()
  await configure(service)
  const deferred = Promise.withResolvers<AuthoredReviewPage>()
  read.mockReturnValueOnce(deferred.promise)
  const active = nextTick(service)
  await nextTick(service)
  expect(read).toHaveBeenCalledTimes(1)
  await service.updateSource(bot.id, null, {})
  await configure(service)
  deferred.resolve(page)
  await active
  expect(store.listItems(bot.id)).toEqual([])
  expect(runtime.queuedCount(bot.id)).toBe(0)

  expect(store.listChats(bot.id)).toEqual([])
  repos = [
    { ...repo, executionHostId: 'ssh:remote' },
    { ...repo, kind: 'folder' }
  ]
  await nextTick(service)
  expect(read).toHaveBeenCalledTimes(1)
})

it('keeps an unbound source readable, and does not enroll it during polling', async () => {
  const { repoId, remoteRevision } = selection()
  store.saveBot({ ...bot, reviewSource: { repoId, remoteRevision } })
  const service = channel()
  await service.tick()
  expect(store.getBot(bot.id)?.reviewSource).toEqual({ repoId, remoteRevision })
  expect(identify).not.toHaveBeenCalled()
  expect(read).not.toHaveBeenCalled()
  await configure(service)
  await nextTick(service)
  expect(store.listOpenItems(bot.id)).toHaveLength(1)
})

it('does not revive an enrollment when its awaited identity read finishes after the owner turns it off', async () => {
  const service = channel()
  const pending = Promise.withResolvers<BotReviewIdentity>()
  identify.mockReturnValueOnce(pending.promise)
  const enrolled = service.updateSource(bot.id, selection(), {})
  await service.updateSource(bot.id, null, {})
  pending.resolve(identity)
  await expect(enrolled).resolves.toBeNull()
  await service.tick()
  expect(store.getBot(bot.id)?.reviewSource).toBeNull()
  expect(read).not.toHaveBeenCalled()
})

it('drops mismatched pages and does not treat failed or empty reads as closure', async () => {
  const service = channel()
  await configure(service)
  await service.tick()
  read
    .mockRejectedValueOnce(new Error('upstream failed'))
    .mockResolvedValueOnce({ ...page, reviews: [] })
  await nextTick(service)
  await nextTick(service)
  expect(warn).toHaveBeenCalledExactlyOnceWith('Could not poll hosted reviews.')
  expect(store.listOpenItems(bot.id)).toHaveLength(1)
  for (const change of [
    { accountId: '11' },
    { projectId: '81' },
    { host: 'other.test' },
    { provider: 'github' as const }
  ]) {
    read.mockResolvedValueOnce({ ...page, ...change, reviews: [{ ...review, state: 'open' }] })
    await nextTick(service)
  }
  expect(launch).toHaveBeenCalledTimes(1)
  expect(send).not.toHaveBeenCalled()
  expect(store.listOpenItems(bot.id)).toHaveLength(1)
})

it('drops an old cursor on failed verification and when the same identity is enrolled again', async () => {
  const service = channel()
  await configure(service)
  read.mockResolvedValue({ ...page, next: 'consented-cursor' })
  await service.tick()
  read.mockResolvedValueOnce(null)
  await nextTick(service)
  await nextTick(service)
  await service.updateSource(bot.id, null, {})
  await configure(service)
  await nextTick(service)
  expect(read.mock.calls.map(([, , cursor]) => cursor)).toEqual([
    null,
    'consented-cursor',
    null,
    null
  ])
})

it('blocks an admitted review send and old-item rewake after revoke and re-enroll', async () => {
  const service = channel()
  await configure(service)
  await service.tick()
  const [item] = store.listItems(bot.id)
  const [chat] = store.listChats(bot.id)
  const handover = runtime.launchBinding().reviewHandoverFence?.(chat.sessionId ?? 'missing')
  expect(handover?.()).toBe(true)
  const entered = Promise.withResolvers<void>()
  const unblock = Promise.withResolvers<void>()
  const handedOff: string[] = []
  send.mockImplementationOnce(async (_, text, beforeRun) => {
    entered.resolve()
    await unblock.promise
    beforeRun?.()
    handedOff.push(text)
    return true
  })
  read.mockResolvedValueOnce({ ...page, reviews: [{ ...review, state: 'merged' }] })
  const delivering = nextTick(service)
  await entered.promise
  await service.updateSource(bot.id, null, {})
  await configure(service)
  expect(handover?.()).toBe(false)
  unblock.resolve()
  await delivering
  expect(handedOff).toEqual([])
  expect(store.getItem(item.id)?.status).not.toBe('done')
  await expect(runtime.resumeAndWake(item.id)).resolves.toBeNull()
  expect(send).toHaveBeenCalledTimes(1)
  expect(() =>
    runtime.launchBinding().profileFor({
      sessionId: chat.sessionId ?? 'missing',
      location: { workspaceId: 'folder', workspaceKind: 'folder' }
    })
  ).toThrow('This review chat is no longer configured.')
})

it('rejects the first prompt when consent is revoked while a review chat is launching', async () => {
  const service = channel()
  await configure(service)
  const entered = Promise.withResolvers<void>()
  const unblock = Promise.withResolvers<void>()
  const handedOff: string[] = []
  launch.mockImplementationOnce(async ({ prompt, beforePrompt }) => {
    entered.resolve()
    await unblock.promise
    beforePrompt?.()
    handedOff.push(prompt)
    return { tabId: null }
  })
  const delivering = service.tick()
  await entered.promise
  await service.updateSource(bot.id, null, {})
  unblock.resolve()
  await delivering
  expect(handedOff).toEqual([])
})

it('finishes the recorded terminal transition even if the bot is paused during delivery', async () => {
  const service = channel()
  await configure(service)
  await service.tick()
  const terminal: AuthoredReview = { ...review, state: 'merged' }
  read.mockResolvedValue({ ...page, reviews: [terminal, { ...terminal, number: 99 }] })
  send.mockImplementationOnce(async (_, __, beforeRun) => {
    beforeRun?.()
    runtime.setPaused(bot.id, true)
    return true
  })
  await nextTick(service)
  runtime.setPaused(bot.id, false)
  await nextTick(service)
  expect(send).toHaveBeenCalledExactlyOnceWith(
    'session-1',
    expect.stringContaining('MR !5: merged'),
    expect.any(Function)
  )
  expect(launch).toHaveBeenCalledTimes(1)
  expect(store.listItems(bot.id)).toEqual([expect.objectContaining({ status: 'done' })])
})

it('limits wakes across restarts while still recording new review events', async () => {
  const service = channel()
  await configure(service)
  for (let i = 0; i < 5; i++) {
    read.mockResolvedValueOnce({
      ...page,
      reviews: Array.from({ length: 6 }, (_, n) => ({
        ...review,
        number: i * 6 + n + 1
      }))
    })
    await nextTick(service)
  }
  read.mockResolvedValueOnce({ ...page, reviews: [{ ...review, number: 31 }] })
  await channel().tick()
  expect(launch).toHaveBeenCalledTimes(30)
  const [latest] = store.listItems(bot.id, 1)
  expect(store.listActivity(latest.id)).toContainEqual(
    expect.objectContaining({ kind: 'review-event', text: expect.stringContaining('MR !31') })
  )
})

it('wakes a dual-enrolled bot once when both channels see the same GitHub PR transition', async () => {
  store.saveBot({ ...bot, channels: ['home', 'pull-requests'] })
  store.saveBot({ ...bot, id: 'pr-only', channels: ['pull-requests'] })
  identify.mockResolvedValue(githubIdentity)
  read.mockResolvedValue(githubPage)
  const service = channel()
  await service.updateSource(bot.id, selection(), {})
  const prs = prChannel()
  await service.tick()
  expect(promptCount('PR #812: opened; checks failed')).toBe(1)
  await ingestPR(prs, prInfo({ ...basePR, checksStatus: 'failure' }))
  expect(promptCount('Checks: 1 failing')).toBe(1)
  expect(store.listChats(bot.id)).toHaveLength(1)
  expect(store.listChats('pr-only')).toHaveLength(1)
  await ingestPR(prs, prInfo({ ...basePR, checksStatus: 'success' }))
  expect(promptCount('checks turned green')).toBe(2)
  read.mockResolvedValue({ ...githubPage, reviews: [{ ...githubReview, checks: 'green' }] })
  await nextTick(service)
  expect(promptCount('checks passed')).toBe(0)
  expect(promptCount('checks turned green')).toBe(2)
})

it('deduplicates across restart and replay when the Pull requests channel wakes first', async () => {
  store.saveBot({ ...bot, channels: ['home', 'pull-requests'] })
  identify.mockResolvedValue(githubIdentity)
  read.mockResolvedValue(githubPage)
  const service = channel()
  await service.updateSource(bot.id, selection(), {})
  const prs = prChannel()
  await ingestPR(prs, prInfo({ ...basePR, checksStatus: 'failure' }))
  expect(promptCount('Checks: 1 failing')).toBe(1)
  await service.tick()
  expect(promptCount('checks failed')).toBe(0)
  const restartedReview = channel()
  const restartedPRs = prChannel()
  await restartedReview.tick()
  await ingestPR(restartedPRs, prInfo({ ...basePR, checksStatus: 'failure' }))
  expect(promptCount('Checks: 1 failing')).toBe(1)
  await ingestPR(restartedPRs, prInfo({ ...basePR, checksStatus: 'success' }))
  expect(promptCount('checks turned green')).toBe(1)
  read.mockResolvedValue({ ...githubPage, reviews: [{ ...githubReview, checks: 'green' }] })
  await nextTick(restartedReview)
  expect(promptCount('checks passed')).toBe(0)
})
