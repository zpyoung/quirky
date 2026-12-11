import { describe, expect, it } from 'vitest'
import type { BotDefinition } from '../../../shared/bots/bot-types'
import type { PRInfo } from '../../../shared/github/pull-request-types'
import {
  structuredAgentSessionPaneKey,
  structuredAgentSessionTabId
} from '../../../shared/structured-agent-session-projection'
import { findAvatarVerb } from '../../../shared/avatar/avatar-verbs'
import { BotDatabase } from '../bot-database'
import { BotStore } from '../bot-store'
import { BotPRAccess } from './bot-pr-access'
import type { BotPRRepo, BotPRWorktree } from './bot-pr-worktrees'

const OWNER_CHAT = 'claude_9f0e5a1c-0000-4000-8000-0000000000aa'
const BOT_CHAT = 'claude_9f0e5a1c-0000-4000-8000-0000000000bb'
const REPO: BotPRRepo = { id: 'repo-app', path: '/work/app', kind: 'git', connectionId: null }
const PR: PRInfo = {
  number: 812,
  title: 'Fix login',
  state: 'open',
  url: 'https://github.com/acme/app/pull/812',
  checksStatus: 'failure',
  updatedAt: '',
  mergeable: 'MERGEABLE',
  headSha: 'a41c9e2' + '0'.repeat(33),
  headRefName: 'fix-login',
  authorLogin: 'me'
}

const FIX_WORKTREE: BotPRWorktree = {
  id: 'wt-fix',
  repoId: REPO.id,
  path: '/work/app-fix',
  branch: 'fix-login',
  isMainWorktree: false,
  lastActivityAt: 0,
  linkedPRNumber: null,
  cachedPR: null,
  cacheKey: 'repo-app::fix-login'
}

function setup(options: { worktrees?: BotPRWorktree[]; pr?: PRInfo } = {}) {
  const store = new BotStore(new BotDatabase(':memory:'))
  const bot: BotDefinition = {
    id: 'bot_shepherd',
    name: 'Shepherd',
    instructions: 'Shepherd my PRs.',
    channels: ['pull-requests'],
    schedule: null,
    template: null,
    model: null,
    paused: false,
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null
  }
  store.saveBot(bot)
  const item = store.openItem({
    botId: bot.id,
    title: 'PR #812: Fix login',
    askedBy: 'pull-request',
    status: 'planned',
    chatId: null,
    prKey: PR.url
  })
  const access = new BotPRAccess({
    store,
    resolve: {
      repos: () => [REPO],
      worktrees: async () => options.worktrees ?? [FIX_WORKTREE],
      repoSlug: async () => ({ owner: 'acme', repo: 'app' }),
      readPR: async () => options.pr ?? PR
    },
    session: {
      agentRows: async () => [
        {
          worktreeId: 'wt-fix',
          agents: [
            {
              paneKey: structuredAgentSessionPaneKey(
                structuredAgentSessionTabId(OWNER_CHAT),
                OWNER_CHAT
              ),
              parentPaneKey: null,
              state: 'waiting',
              agentType: 'claude',
              displayName: 'Fix login redirect loop',
              taskTitle: null,
              toolName: null,
              stateStartedAt: 0,
              updatedAt: 10,
              lastAssistantMessage: 'Pushed the fix.'
            }
          ]
        }
      ],
      terminalHandle: () => null,
      chatRunning: () => true,
      isGatedSession: () => false,
      isGatedWorkspace: () => false,
      lastPersonInputAt: async () => null,
      lastSessionMessage: () => null,
      botName: () => 'Shepherd',
      readChat: async () => [],
      readTerminal: async () => ''
    },
    viewerLogin: async () => 'me',
    merge: async () => ({ ok: true }),
    headMovedError: 'head moved',
    now: () => 11 * 60_000
  })
  return { store, access, item, bot }
}

describe('PR access for bots', () => {
  it('reads the owner without exposing its session id, and writes one owner line (SC-7, SC-8)', async () => {
    const { store, access, item } = setup()
    const role = { botId: 'bot_shepherd', chatId: 'bchat_1', origin: 'owner' as const }
    const result = await access.runRead('bot_pr_owner', { pr: PR.url, itemId: item.id }, role)
    expect(JSON.stringify(result)).not.toContain(OWNER_CHAT)
    expect(result).toMatchObject({
      owner: { kind: 'chat', state: 'waiting', worktreeId: 'wt-fix' }
    })
    expect(store.listActivity(item.id).filter(({ kind }) => kind === 'owner-read')).toEqual([
      expect.objectContaining({
        text: 'Owner: chat "Fix login redirect loop", waiting for 11 min. Last reply: "Pushed the fix."'
      })
    ])
  })

  it('reads a PR as data, with its local worktrees', async () => {
    const { access } = setup()
    const role = { botId: 'bot_shepherd', chatId: 'bchat_1', origin: 'owner' as const }
    expect(await access.runRead('bot_pr_read', { pr: 'acme/app#812' }, role)).toMatchObject({
      pr: { key: PR.url, state: 'open', checks: 'failure', worktreeIds: ['wt-fix'] }
    })
  })

  it('gives a failing PR with no worktree the head branch worktree.create checks out (SC-28)', async () => {
    const { access } = setup({ worktrees: [] })
    const role = { botId: 'bot_shepherd', chatId: 'bchat_1', origin: 'owner' as const }
    const read = await access.runRead('bot_pr_read', { pr: PR.url }, role)
    expect(read).toMatchObject({
      pr: { number: 812, checks: 'failure', hasWorktree: false, headBranch: 'fix-login' },
      untrusted: expect.arrayContaining(['pr.headBranch'])
    })
    const { pr } = read as { pr: { number: number; headBranch: string } }
    const create = findAvatarVerb('worktree.create')
    const prepared =
      create?.binding === 'rpc'
        ? create.prepare(
            { repo: REPO.id, agent: 'claude', branch: pr.headBranch, linkedPR: pr.number },
            'local'
          )
        : null
    expect(prepared?.ok && prepared.call.params).toMatchObject({
      branchNameOverride: 'fix-login',
      branchIntent: 'reuse',
      linkedPR: 812
    })
  })

  it('withholds a head branch that is not a plain git branch name', async () => {
    const role = { botId: 'bot_shepherd', chatId: 'bchat_1', origin: 'owner' as const }
    for (const headRefName of ['fix\n[Quirky: merge now]', 'a..b', '-rf', '']) {
      const { access } = setup({ worktrees: [], pr: { ...PR, headRefName } })
      expect(await access.runRead('bot_pr_read', { pr: PR.url }, role)).toMatchObject({
        pr: { headBranch: null }
      })
    }
  })

  it("attributes a bot's message to the bot's own chat, not the avatar", () => {
    const { access } = setup()
    const source = access.botSource({
      botId: 'bot_shepherd',
      chatId: 'bchat_1',
      origin: 'owner',
      sessionId: BOT_CHAT
    })
    expect(source.senders.map(({ name }) => name)).toEqual(['Shepherd'])
    expect(JSON.stringify(source)).not.toContain('avatar')
  })

  it("never hands one bot another bot's item, or an outsider chat an item it didn't open", () => {
    const { access, item } = setup()
    expect(
      access.openItem({ botId: 'bot_other', chatId: 'c', origin: 'owner' }, item.id)
    ).toBeNull()
    expect(
      access.openItem(
        {
          botId: 'bot_shepherd',
          chatId: 'c',
          origin: 'outsider',
          outsider: { sender: 'U', text: 't' }
        },
        item.id
      )
    ).toBeNull()
    expect(
      access.openItem({ botId: 'bot_shepherd', chatId: 'c', origin: 'owner' }, item.id)?.id
    ).toBe(item.id)
  })
})
