import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { AGENT_MENTION_ERROR_CODES as CODES } from '../../../shared/agent-mention-types'
import { getDefaultWorkspaceSession } from '../../../shared/constants'
import { makePaneKey } from '../../../shared/stable-pane-id'
import type { WorkspaceSessionState } from '../../../shared/workspace-session-state-types'
import { fixture } from '../../persistence/loading-store/profile-state-delayed-authority-fixture'
import { applyPtyBinding } from '../../persistence/loading-store/pty-binding-session-update'
import { OrchestrationDb } from '../orchestration/db'
import { rewriteAgentMentionRecipient } from './agent-mention-recipient'
import { AgentMentionService } from './agent-mention-service'
import {
  listAgentMentionTerminalPanes,
  type AgentMentionPaneLeaf
} from './agent-mention-terminal-panes'
import { AgentMentionTerminalPings } from './agent-mention-terminal-pings'
import {
  chatRecord,
  mentionTestDirectory,
  mentionTestStore
} from './agent-mention-test-store.test-fixture'
import { terminalMentionHandleStore } from './terminal-mention-handle-store'

vi.mock('../../ssh/config/ssh-config-parser', () => ({
  loadUserSshConfig: () => ({ hosts: [] }),
  sshConfigHostsToTargets: () => []
}))

const BINDING = {
  worktreeId: 'repo-local::/fixture/local',
  tabId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  leafId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  ptyId: 'repo-local::/fixture/local@@pane0001',
  incarnationId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
}
const NEXT_INCARNATION = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const NEXT_LEAF = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
const CHAT = 'claude_aaaaaaaa_0001'
const TIDE = '@tide'
const MESSAGE = 'Check the inert terminal.'

type LivePane = AgentMentionPaneLeaf & {
  handle: string
  incarnationId: string
  name: string
}

function pane(overrides: Partial<LivePane> = {}): LivePane {
  return {
    ...BINDING,
    handle: 'term_before',
    name: 'tide',
    connected: true,
    writable: true,
    lastAgentStatus: 'idle',
    lastAgentStatusObservedLive: true,
    ...overrides
  }
}

function reboundLayout(binding: typeof BINDING): WorkspaceSessionState {
  const session = getDefaultWorkspaceSession()
  applyPtyBinding(binding, session, binding.worktreeId, makePaneKey(binding.tabId, binding.leafId))
  return session
}

async function withRestart(
  test: (context: {
    session: WorkspaceSessionState
    restart: (panes: LivePane[]) => ReturnType<typeof openMentions>
    persist: (binding: typeof BINDING) => Promise<WorkspaceSessionState>
  }) => Promise<void>
): Promise<void> {
  const { store, readState } = await fixture()
  const persist = async (binding: typeof BINDING): Promise<WorkspaceSessionState> => {
    await store.persistPtyBinding(binding)
    return readState().workspaceSession
  }
  const session = await persist(BINDING)
  const scratch = mkdtempSync(join(tmpdir(), 'terminal-mention-ledger-'))
  const path = join(scratch, 'orchestration.db')
  let db = new OrchestrationDb(path)
  try {
    db.db
      .prepare('INSERT INTO terminal_mention_handles (pane_key, handle) VALUES (?, ?)')
      .run(makePaneKey(BINDING.tabId, BINDING.leafId), 'legacy-pane')
    const before = openMentions(db, session, [pane()])
    await expect(
      before.directory.rename({ terminalHandle: 'term_before', handle: 'tide' })
    ).resolves.toMatchObject({
      ok: true,
      target: { terminalHandle: 'term_before', handle: 'tide' }
    })
    await test({
      session,
      persist,
      restart: (panes) => {
        db.close()
        db = new OrchestrationDb(path)
        return openMentions(db, readState().workspaceSession, panes)
      }
    })
  } finally {
    db.close()
    rmSync(scratch, { recursive: true, force: true })
  }
}

function openMentions(db: OrchestrationDb, session: WorkspaceSessionState, panes: LivePane[]) {
  const current = { session, panes, beforeWrite: () => {} }
  const typed: { terminalHandle: string; text: string }[] = []
  const statuses: (string | undefined)[] = []
  const pings = new AgentMentionTerminalPings({
    listPanes: () =>
      listAgentMentionTerminalPanes({
        leaves: current.panes,
        handleOf: (leaf) => leaf.handle,
        ptyOf: (ptyId) => current.panes.find((leaf) => leaf.ptyId === ptyId),
        ownedSessionOf: () => current.session,
        agentOf: () => 'codex',
        reportedStateOf: () => null,
        nameOf: (leaf) => leaf.name
      }),
    isSettledForDelivery: () => true,
    confirmAgentRunning: async () => true,
    typePrompt: async ({ terminalHandle, text, options }) => {
      current.beforeWrite()
      const pty = current.panes.find((leaf) => leaf.handle === terminalHandle)
      if (!pty?.ptyId) {
        throw new Error('The synthetic writer has no PTY')
      }
      await options.beforeWrite?.(pty.ptyId)
      typed.push({ terminalHandle, text })
    }
  })
  const directory = mentionTestDirectory(
    mentionTestStore([chatRecord(CHAT)]),
    pings,
    undefined,
    () => terminalMentionHandleStore(db)
  )
  const service = new AgentMentionService({
    directory,
    host: {
      sendTurn: async () => {
        throw new Error('Unexpected structured send')
      },
      sendTerminal: ({ onSettled, ...input }) =>
        pings.deliver({
          ...input,
          onSettled: (fate) => onSettled?.(fate === 'dropped' ? 'undelivered' : fate)
        }),
      writeMention: async (_id, body) => {
        statuses.push(body.delivery)
      },
      findOutgoingMention: async () => null
    }
  })
  return {
    current,
    pings,
    typed,
    statuses,
    directory,
    mailTo: (to: string) => rewriteAgentMentionRecipient(to, async () => directory),
    send: (to = TIDE) =>
      service.send({ sender: { kind: 'user', sessionId: CHAT }, to, text: MESSAGE })
  }
}

it('reattaches the unique named owner from disk with a different terminal handle and display title', async () => {
  await withRestart(async ({ restart }) => {
    const host = restart([pane({ handle: 'term_after', name: 'Renamed label' })])
    const listed = await host.directory.list()
    expect(listed).toHaveLength(2)
    expect(listed.filter(({ handle }) => handle === 'tide')).toEqual([
      expect.objectContaining({ kind: 'terminal', terminalHandle: 'term_after' })
    ])
    expect(host.directory.describeTerminal('term_before')).toBeNull()
    await expect(host.mailTo(TIDE)).resolves.toBe('term_after')
    await expect(host.send()).resolves.toMatchObject({
      delivery: 'accepted',
      to: {
        handle: 'tide',
        terminalHandle: 'term_after',
        name: 'Renamed label'
      }
    })
    expect(host.typed).toEqual([
      { terminalHandle: 'term_after', text: expect.stringContaining(MESSAGE) }
    ])
    await expect(host.mailTo('@legacy-pane')).resolves.toBe('@legacy-pane')
    await expect(
      host.directory.rename({ terminalHandle: 'term_after', handle: 'legacy-pane' })
    ).resolves.toMatchObject({ ok: false, code: CODES.handleTaken })
  })
})

it.each([
  'another tab with the same leaf and label',
  'another leaf with the same tab and label',
  'a new live incarnation behind the same PTY id',
  'a fully rebound saved and live incarnation',
  'an old incarnation behind a rebound saved PTY id',
  'an ambiguous live pane key',
  'an ambiguous layout leaf',
  'a removed session with stale graph evidence',
  'a same-basename workspace'
] as const)('does not give the old alias to %s', async (scenario) => {
  await withRestart(async ({ session, restart, persist }) => {
    const fresh = pane({ handle: 'term_after' })
    const host = restart([fresh])
    const layout = session.terminalLayoutsByTabId[BINDING.tabId]
    switch (scenario) {
      case 'another tab with the same leaf and label':
        fresh.tabId = 'replacement-tab'
        host.current.session = reboundLayout({ ...BINDING, tabId: fresh.tabId })
        break
      case 'another leaf with the same tab and label':
        fresh.leafId = NEXT_LEAF
        host.current.session = reboundLayout({ ...BINDING, leafId: fresh.leafId })
        break
      case 'a new live incarnation behind the same PTY id':
        fresh.incarnationId = NEXT_INCARNATION
        break
      case 'a fully rebound saved and live incarnation':
        fresh.incarnationId = NEXT_INCARNATION
        host.current.session = await persist({ ...BINDING, incarnationId: NEXT_INCARNATION })
        break
      case 'an old incarnation behind a rebound saved PTY id':
        host.current.session = await persist({ ...BINDING, incarnationId: NEXT_INCARNATION })
        break
      case 'an ambiguous live pane key':
        host.current.panes.push(pane({ handle: 'term_conflict' }))
        break
      case 'an ambiguous layout leaf':
        host.current.session = session
        layout.root = {
          type: 'split',
          direction: 'horizontal',
          first: { type: 'leaf', leafId: BINDING.leafId },
          second: { type: 'leaf', leafId: BINDING.leafId }
        }
        break
      case 'a removed session with stale graph evidence':
        host.current.session = { ...session, tabsByWorktree: {} }
        break
      case 'a same-basename workspace':
        fresh.worktreeId = 'another-repo::/elsewhere/local'
        host.current.session = reboundLayout({ ...BINDING, worktreeId: fresh.worktreeId })
        break
    }
    expect((await host.directory.list()).map(({ handle }) => handle)).not.toContain('tide')
    await expect(host.directory.ownerOf('tide')).resolves.toBeNull()
    await expect(host.mailTo(TIDE)).resolves.toBe(TIDE)
    await expect(host.send()).rejects.toMatchObject({ code: CODES.handleUnknown })
    expect(host.typed).toEqual([])
  })
})

it('drops a held ping when the same handle and PTY id gain a new incarnation', async () => {
  await withRestart(async ({ restart, persist }) => {
    const held = pane({ handle: 'term_after', lastAgentStatus: 'working' })
    const host = restart([held])
    await expect(host.send()).resolves.toMatchObject({ delivery: 'pending' })
    host.current.session = await persist({ ...BINDING, incarnationId: NEXT_INCARNATION })
    held.incarnationId = NEXT_INCARNATION
    held.lastAgentStatus = 'idle'
    await host.pings.flushHeld()
    expect(host.statuses).toEqual(['pending', 'undelivered'])
    expect(host.typed).toEqual([])
  })
})

it('refuses a replacement between recipient selection and the first prompt write', async () => {
  await withRestart(async ({ restart }) => {
    const live = pane({ handle: 'term_after' })
    const host = restart([live])
    host.current.beforeWrite = () => {
      live.incarnationId = NEXT_INCARNATION
    }
    await expect(host.send()).rejects.toMatchObject({
      code: CODES.undelivered,
      message: expect.stringContaining('terminal_mention_target_changed')
    })
    expect(host.typed).toEqual([])
  })
})
