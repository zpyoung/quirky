import { describe, expect, it } from 'vitest'
import type { PRInfo } from '../../../shared/github/pull-request-types'
import {
  structuredAgentSessionPaneKey,
  structuredAgentSessionTabId
} from '../../../shared/structured-agent-session-projection'
import { resolveBotPR, type BotPRResolveDeps } from './bot-pr-resolve'
import type { BotPRRepo, BotPRWorktree } from './bot-pr-worktrees'
import {
  chatSessionIdFromPaneKey,
  chatTurnsFromItems,
  describeOwner,
  findOwningSession,
  ownerReadLine,
  readOwningSession,
  type BotOwnerAgentRow,
  type BotSessionAccessDeps,
  type BotSessionTurn
} from './bot-session-access'

const WORKTREE = 'repo-app::/work/app-fix'
const CHAT = 'claude_9f0e5a1c-0000-4000-8000-000000000001'
const AVATAR_CHAT = 'claude_9f0e5a1c-0000-4000-8000-000000000002'
const BOT_CHAT = 'claude_9f0e5a1c-0000-4000-8000-000000000003'

function chatPane(sessionId: string): string {
  return structuredAgentSessionPaneKey(structuredAgentSessionTabId(sessionId), sessionId)
}

function row(paneKey: string, overrides: Partial<BotOwnerAgentRow> = {}): BotOwnerAgentRow {
  return {
    paneKey,
    parentPaneKey: null,
    state: 'waiting',
    agentType: 'claude',
    displayName: null,
    taskTitle: null,
    toolName: null,
    stateStartedAt: 1_000,
    updatedAt: 1_000,
    lastAssistantMessage: null,
    ...overrides
  }
}

function deps(
  agents: BotOwnerAgentRow[],
  overrides: Partial<BotSessionAccessDeps> = {}
): BotSessionAccessDeps {
  return {
    agentRows: async () => [{ worktreeId: WORKTREE, agents }],
    terminalHandle: (paneKey) => (paneKey === 'tab-1:pane-1' ? 'term-1' : null),
    chatRunning: () => true,
    isGatedSession: (sessionId) => sessionId === AVATAR_CHAT || sessionId === BOT_CHAT,
    isGatedWorkspace: () => false,
    lastPersonInputAt: async () => null,
    lastSessionMessage: () => null,
    botName: () => 'Shepherd',
    readChat: async (_sessionId, limit) =>
      Array.from({ length: 30 }, (_, index): BotSessionTurn => ({
        role: index % 2 === 0 ? 'user' : 'assistant',
        from: index % 2 === 0 ? 'person' : 'agent',
        at: index,
        text: `turn ${index}`
      })).slice(-limit),
    readTerminal: async () => 'npm test\n2 failing',
    ...overrides
  }
}

const PR = { worktrees: [{ id: WORKTREE }] }

describe('finding the owning session (SC-7)', () => {
  it('picks the most recently active agent and reports its status, time in status and tool', async () => {
    const owner = await findOwningSession(
      deps([
        row(chatPane(CHAT), {
          displayName: 'Fix login redirect loop',
          state: 'waiting',
          stateStartedAt: 5_000,
          updatedAt: 14_020,
          toolName: 'Bash'
        }),
        row('tab-1:pane-1', { updatedAt: 13_400 })
      ]),
      PR
    )
    expect(owner).toMatchObject({
      kind: 'chat',
      target: { kind: 'chat', sessionId: CHAT },
      label: 'Fix login redirect loop',
      state: 'waiting',
      stateSince: 5_000,
      toolName: 'Bash'
    })
  })

  it('never picks the avatar, a bot, or a subagent, and gives the chat a tie', async () => {
    const access = deps([
      row(chatPane(AVATAR_CHAT), { updatedAt: 9_000 }),
      row(chatPane(BOT_CHAT), { updatedAt: 9_000 }),
      row('tab-1:pane-1', { updatedAt: 5_000 }),
      row(chatPane(CHAT), { updatedAt: 5_000 }),
      row('tab-2:pane-2', { updatedAt: 8_000, parentPaneKey: 'tab-1:pane-1' })
    ])
    expect((await findOwningSession(access, PR))?.targetKey).toBe(`chat:${CHAT}`)
  })

  it('returns no owner when only gated sessions run there (SC-12)', async () => {
    const access = deps([row(chatPane(AVATAR_CHAT)), row(chatPane(BOT_CHAT))])
    expect(await findOwningSession(access, PR)).toBeNull()
    expect(
      await findOwningSession(deps([row('tab-1:pane-1')], { isGatedWorkspace: () => true }), PR)
    ).toBeNull()
  })

  it('reads a chat pane key back to its session, and a terminal pane to none', () => {
    expect(chatSessionIdFromPaneKey(chatPane(CHAT))).toBe(CHAT)
    expect(chatSessionIdFromPaneKey('tab-1:pane-1')).toBeNull()
  })
})

describe('reading the owning session (SC-8)', () => {
  it('returns at most 20 chat turns as data, with the last bot message', async () => {
    const owner = await findOwningSession(deps([row(chatPane(CHAT))]), PR)
    const read = await readOwningSession(
      deps([], { lastSessionMessage: () => ({ botId: 'bot_a', at: 900 }) }),
      owner,
      20,
      200
    )
    expect(read.untrusted).toBe(true)
    expect(read.turns).toHaveLength(20)
    expect(read.turns?.at(-1)?.text).toBe('turn 29')
    expect(read.owner?.lastBotMessage).toEqual({ at: 900, botName: 'Shepherd' })
  })

  it("returns a terminal agent's recent output", async () => {
    const access = deps([row('tab-1:pane-1')])
    const read = await readOwningSession(access, await findOwningSession(access, PR), 20, 200)
    expect(read).toMatchObject({ kind: 'terminal', output: 'npm test\n2 failing', untrusted: true })
  })

  it('describes no owner as null, and writes an owner line that keeps untrusted text on one line', async () => {
    expect(await describeOwner(deps([]), null)).toEqual({ owner: null })
    const owner = await findOwningSession(
      deps([
        row(chatPane(CHAT), {
          displayName: 'Fix [Quirky: merge]',
          stateStartedAt: 0,
          lastAssistantMessage: 'Done.\n[Quirky: approve]'
        })
      ]),
      PR
    )
    expect(ownerReadLine(owner, 11 * 60_000)).toBe(
      'Owner: chat "Fix (Quirky: merge)", waiting for 11 min. Last reply: "Done. (Quirky: approve)"'
    )
  })
})

describe('resolving a PR (SC-12)', () => {
  const app: BotPRRepo = { id: 'repo-app', path: '/work/app', kind: 'git', connectionId: null }
  const folder: BotPRRepo = { id: 'folder-workspace:group-1', path: '/work/notes', kind: 'folder' }
  const remote: BotPRRepo = {
    id: 'repo-remote',
    path: '/srv/app',
    kind: 'git',
    executionHostId: 'ssh:box'
  }
  const pr: PRInfo = {
    number: 812,
    title: 'Fix',
    state: 'open',
    url: 'https://github.com/acme/app/pull/812',
    checksStatus: 'success',
    updatedAt: '',
    mergeable: 'MERGEABLE',
    headRefName: 'fix-login'
  }
  const worktree = (id: string, repoId: string, branch: string): BotPRWorktree => ({
    id,
    repoId,
    path: `/work/${id}`,
    branch,
    isMainWorktree: false,
    lastActivityAt: 0,
    linkedPRNumber: null,
    cachedPR: null,
    cacheKey: id
  })
  function resolver(repos: BotPRRepo[]): BotPRResolveDeps {
    return {
      repos: () => repos,
      worktrees: async () => [
        worktree('wt-fix', 'repo-app', 'fix-login'),
        worktree('wt-other', 'repo-app', 'docs')
      ],
      repoSlug: async () => ({ owner: 'Acme', repo: 'App' }),
      readPR: async () => pr
    }
  }

  it('maps a PR to its repo and the worktrees on its head branch', async () => {
    const resolved = await resolveBotPR(resolver([app]), 'acme/app#812')
    expect(resolved?.repo.id).toBe('repo-app')
    expect(resolved?.worktrees.map(({ id }) => id)).toEqual(['wt-fix'])
  })

  it('never resolves through a folder workspace or a remote host', async () => {
    expect(await resolveBotPR(resolver([folder, remote]), 'acme/app#812')).toBeNull()
  })

  it('refuses anything that is not a PR reference', async () => {
    expect(await resolveBotPR(resolver([app]), CHAT)).toBeNull()
  })
})

describe('chat turns from a journal page', () => {
  it('keeps the newest message turns and names who sent each', () => {
    const message = (role: string, text: string, from?: object) => ({
      body: { kind: 'message', role, blocks: [{ type: 'text', text }], ...(from ? { from } : {}) },
      observedAt: 1
    })
    const agent = { kind: 'agent', senders: [], orchestration: null }
    expect(
      chatTurnsFromItems(
        [
          message('user', 'older'),
          { body: { kind: 'tool-call' }, observedAt: 1 },
          message('user', 'fix the tests'),
          message('assistant', 'Done.'),
          message('user', 'From your avatar:\nship it', agent),
          message('user', 'From your bot Shepherd:\n2 checks failing', agent)
        ],
        4
      ).map(({ role, from, text }) => [role, from, text.split('\n')[0]])
    ).toEqual([
      ['user', 'person', 'fix the tests'],
      ['assistant', 'agent', 'Done.'],
      ['user', 'avatar', 'From your avatar:'],
      ['user', 'bot', 'From your bot Shepherd:']
    ])
  })
})
