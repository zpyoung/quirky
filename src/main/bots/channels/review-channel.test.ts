import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BotDefinition } from '../../../shared/bots/bot-types'
import type { Repo } from '../../../shared/repo-types'
import { toolFreeProfile } from '../../avatar/avatar-engine-launch'
import type {
  AuthoredReview,
  AuthoredReviewPage
} from '../../source-control/authored-review-observation'
import { BotDatabase } from '../bot-database'
import { BotRuntime, type BotChatLauncher } from '../bot-runtime'
import { BotStore } from '../bot-store'
import { BotReviewChannel } from './review-channel'
import { botReviewRepository, type readAuthoredReviews } from './review-repositories'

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
const page: AuthoredReviewPage = {
  provider: 'gitlab',
  host: 'gitlab.example.test',
  project: 'team/project',
  projectId: '80',
  accountId: '10',
  reviews: [review],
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
const warn = vi.fn<(message: string) => void>()

beforeEach(async () => {
  homePath = await mkdtemp(join(tmpdir(), 'quirky-review-bot-'))
  database = new BotDatabase(':memory:')
  now = 9_000_000
  repos = [repo]
  sequence = 0
  launch.mockReset().mockResolvedValue({ tabId: null })
  send.mockReset().mockResolvedValue(true)
  read.mockReset().mockResolvedValue(page)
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

function configure(selected: Repo = repo): void {
  const source = botReviewRepository(selected)
  if (source === null) {
    throw new Error('Fixture has no supported repository identity')
  }
  store.saveBot({ ...bot, reviewSource: source })
}

function channel(): BotReviewChannel {
  return new BotReviewChannel({ runtime, repos: () => repos, read, warn, now: () => now })
}

async function nextTick(service: BotReviewChannel): Promise<void> {
  now += 120_000
  await service.tick()
}

it('delivers changes once to only the configured bot; old hosts cannot reopen review sessions as owner chats', async () => {
  configure()
  store.saveBot({ ...bot, id: 'not-configured' })
  const service = channel()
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
    expect.stringContaining('MR !5: checks failed')
  )
  expect(
    store.listActivity(chat.itemId ?? '').filter(({ kind }) => kind === 'review-event')
  ).toHaveLength(2)
})

it('does no work while unconfigured, serializes active polls, and discards a result after revocation', async () => {
  const service = channel()
  await service.tick()
  expect(read).not.toHaveBeenCalled()
  configure()
  const deferred = Promise.withResolvers<AuthoredReviewPage>()
  read.mockReturnValueOnce(deferred.promise)
  const active = nextTick(service)
  await nextTick(service)
  expect(read).toHaveBeenCalledTimes(1)
  store.saveBot({ ...bot, reviewSource: null })
  deferred.resolve(page)
  await active
  expect(store.listItems(bot.id)).toEqual([])
  expect(runtime.queuedCount(bot.id)).toBe(0)

  configure()
  repos = [
    { ...repo, executionHostId: 'ssh:remote' },
    { ...repo, kind: 'folder' }
  ]
  await nextTick(service)
  expect(read).toHaveBeenCalledTimes(1)
})

it('keeps account and forge snapshots separate and does not treat failed or empty reads as closure', async () => {
  configure()
  const service = channel()
  await service.tick()
  read
    .mockRejectedValueOnce(new Error('upstream failed'))
    .mockResolvedValueOnce({ ...page, reviews: [] })
  await nextTick(service)
  await nextTick(service)
  expect(warn).toHaveBeenCalledExactlyOnceWith('Could not poll hosted reviews.')
  expect(store.listOpenItems(bot.id)).toHaveLength(1)
  read.mockResolvedValueOnce({ ...page, accountId: '11', reviews: [{ ...review, state: 'open' }] })
  await nextTick(service)
  read.mockResolvedValueOnce({ ...page, provider: 'github' })
  await nextTick(service)
  expect(launch).toHaveBeenCalledTimes(3)
  expect(send).not.toHaveBeenCalled()
  expect(store.listOpenItems(bot.id)).toHaveLength(3)
})

it('records and delivers a terminal transition once without waking for historical merges', async () => {
  configure()
  const service = channel()
  await service.tick()
  const terminal: AuthoredReview = { ...review, state: 'merged' }
  read.mockResolvedValue({ ...page, reviews: [terminal, { ...terminal, number: 99 }] })
  await nextTick(service)
  await nextTick(service)
  expect(send).toHaveBeenCalledExactlyOnceWith(
    'session-1',
    expect.stringContaining('MR !5: merged')
  )
  expect(launch).toHaveBeenCalledTimes(1)
  expect(store.listItems(bot.id)).toEqual([expect.objectContaining({ status: 'done' })])
})

it('limits wakes across restarts while still recording new review events', async () => {
  configure()
  const service = channel()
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
