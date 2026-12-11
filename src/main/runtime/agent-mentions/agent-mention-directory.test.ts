import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OrchestrationDb } from '../orchestration/db'
import { terminalMentionHandleStore } from './terminal-mention-handle-store'
import { AGENT_MENTION_ERROR_CODES as CODES } from '../../../shared/agent-mention-types'
import { rewriteAgentMentionRecipient } from './agent-mention-recipient'
import {
  chatRecord,
  clearedRecord,
  mentionTestDirectory,
  mentionTestStore
} from './agent-mention-test-store.test-fixture'

const ALPHA = 'claude_aaaaaaaa_0001'
const ALPHA_AFTER_CLEAR = 'claude_aaaaaaaa_0002'
const BRAVO = 'codex_bbbbbbbb_0001'

function twoChats(visible?: () => string[]) {
  return mentionTestStore(
    [
      clearedRecord(chatRecord(ALPHA), ALPHA_AFTER_CLEAR),
      chatRecord(ALPHA_AFTER_CLEAR, { conversationName: 'Fix login' }),
      chatRecord(BRAVO, { provider: 'codex' })
    ],
    visible
  )
}

describe('AgentMentionDirectory', () => {
  it('gives each conversation one distinct handle, held on its /clear lineage root', async () => {
    const store = twoChats()
    const agents = await mentionTestDirectory(store).list()

    expect(agents.map((agent) => agent.sessionId).sort()).toEqual([ALPHA, BRAVO])
    expect(new Set(agents.map((agent) => agent.handle)).size).toBe(2)
    expect(store.records.get(ALPHA)?.mentionHandle).toBeDefined()
    expect(store.records.get(ALPHA_AFTER_CLEAR)?.mentionHandle).toBeUndefined()
    expect(agents.find((agent) => agent.sessionId === ALPHA)).toMatchObject({
      liveSessionId: ALPHA_AFTER_CLEAR,
      name: 'Fix login'
    })
  })

  it('keeps a handle across a restart: a fresh directory reads the stored one', async () => {
    const store = twoChats()
    const before = await mentionTestDirectory(store).list()
    const after = await mentionTestDirectory(store).list()
    expect(after.map((agent) => agent.handle)).toEqual(before.map((agent) => agent.handle))
  })

  it('resolves a handle however it is typed to the session the chat runs in now', async () => {
    const store = twoChats()
    const directory = mentionTestDirectory(store)
    await directory.rename({ sessionId: ALPHA_AFTER_CLEAR, handle: 'neon' })

    const resolved = await directory.resolve('@Neon')
    expect(resolved).toMatchObject({
      ok: true,
      target: { handle: 'neon', sessionId: ALPHA, liveSessionId: ALPHA_AFTER_CLEAR }
    })
  })

  it('refuses a group name, an unknown handle and a closed chat', async () => {
    let open = [ALPHA_AFTER_CLEAR, BRAVO]
    const store = twoChats(() => open)
    const directory = mentionTestDirectory(store)
    await directory.rename({ sessionId: BRAVO, handle: 'bravo' })
    open = [ALPHA_AFTER_CLEAR]

    expect(await directory.resolve('@all')).toMatchObject({ ok: false, code: CODES.handleReserved })
    expect(await directory.resolve('@ghost')).toMatchObject({
      ok: false,
      code: CODES.handleUnknown
    })
    expect(await directory.resolve('@bravo')).toMatchObject({
      ok: false,
      code: CODES.targetUnreachable
    })
    expect((await directory.list()).map((agent) => agent.sessionId)).toEqual([ALPHA])
  })

  it('refuses a rename to a handle another agent holds or a reserved name', async () => {
    const directory = mentionTestDirectory(twoChats())
    await directory.rename({ sessionId: ALPHA, handle: 'neon' })

    expect(await directory.rename({ sessionId: BRAVO, handle: '@NEON' })).toMatchObject({
      ok: false,
      code: CODES.handleTaken
    })
    expect(await directory.rename({ sessionId: BRAVO, handle: 'idle' })).toMatchObject({
      ok: false,
      code: CODES.handleReserved
    })
    expect(await directory.rename({ sessionId: ALPHA, handle: 'neon' })).toMatchObject({ ok: true })
  })

  it('hands terminal agents handles unique against chats', async () => {
    const store = twoChats()
    const directory = mentionTestDirectory(store, {
      list: () => [{ terminalHandle: 'term_1', agent: 'claude', name: null, workspaceId: 'w' }],
      deliver: async () => 'accepted'
    })
    const agents = await directory.list()
    const terminal = agents.find((agent) => agent.kind === 'terminal')

    expect(new Set(agents.map((agent) => agent.handle)).size).toBe(3)
    expect(await directory.resolve(`@${terminal?.handle}`)).toMatchObject({
      ok: true,
      target: { kind: 'terminal', terminalHandle: 'term_1' }
    })
  })

  it('preserves a renamed terminal handle across database reopen and PTY reattachment', async () => {
    const profile = mkdtempSync(join(tmpdir(), 'terminal-mention-handles-'))
    const dbPath = join(profile, 'orchestration.db')
    let db = new OrchestrationDb(dbPath)
    const store = twoChats()
    const base = { agent: 'claude', name: null, workspaceId: 'w' }
    let terminals = [{ ...base, paneKey: 'tab:leaf', terminalHandle: 'term_before' }]
    const source = { list: () => terminals, deliver: async () => 'accepted' as const }
    const directory = () =>
      mentionTestDirectory(store, source, undefined, () => terminalMentionHandleStore(db))
    try {
      await expect(
        directory().rename({ terminalHandle: 'term_before', handle: 'tide' })
      ).resolves.toMatchObject({ ok: true })
      db.close()
      db = new OrchestrationDb(dbPath)

      const restored = directory()
      terminals = [{ ...base, paneKey: 'other:leaf', terminalHandle: 'term_other' }]
      await expect(
        restored.rename({ terminalHandle: 'term_other', handle: 'tide' })
      ).resolves.toMatchObject({ ok: false, code: CODES.handleTaken })
      terminals.push({ ...base, paneKey: 'tab:leaf', terminalHandle: 'term_after' })
      await expect(restored.resolve('@tide')).resolves.toMatchObject({
        ok: true,
        target: { handle: 'tide', terminalHandle: 'term_after' }
      })
    } finally {
      db.close()
      rmSync(profile, { recursive: true, force: true })
    }
  })

  it('turns `orchestration send --to @handle` into the chat address, and leaves groups alone', async () => {
    const directory = mentionTestDirectory(twoChats())
    await directory.rename({ sessionId: BRAVO, handle: 'bravo' })
    const lookup = async () => directory

    expect(await rewriteAgentMentionRecipient('@bravo', lookup)).toBe(`quirky_session_id:${BRAVO}`)
    expect(await rewriteAgentMentionRecipient('@all', lookup)).toBe('@all')
    expect(await rewriteAgentMentionRecipient('@worktree:wt-1', lookup)).toBe('@worktree:wt-1')
    expect(await rewriteAgentMentionRecipient('@nobody', lookup)).toBe('@nobody')
  })

  it('keeps saved peer names from handles: a rename is refused and a holder is renamed', async () => {
    const store = twoChats()
    let peers = new Set<string>()
    const directory = mentionTestDirectory(store, null, () => peers)
    await directory.rename({ sessionId: ALPHA, handle: 'neon' })
    peers = new Set(['neon', 'fable'])

    expect(await directory.rename({ sessionId: BRAVO, handle: 'fable' })).toMatchObject({
      ok: false,
      code: CODES.handleReserved
    })
    expect(await directory.resolve('@@neon')).toMatchObject({
      ok: false,
      code: CODES.handleReserved
    })
    const handles = (await directory.list()).map((agent) => agent.handle)
    expect(handles).toHaveLength(2)
    expect(handles).not.toContain('neon')
    expect(store.records.get(ALPHA)?.mentionHandle).not.toBe('neon')
  })

  it('never lists or pings a consult peer’s own session', async () => {
    const store = mentionTestStore([
      chatRecord(ALPHA),
      chatRecord(BRAVO, {
        provider: 'codex',
        mentionHandle: 'bravo',
        peerOf: {
          leadSessionId: ALPHA,
          peerKey: 'saved:p-neon',
          peer: {
            name: 'neon',
            agent: 'codex',
            model: 'gpt-5.1',
            effort: null,
            color: 'peer-3',
            harnessVersion: null
          },
          lastContextItemId: null,
          retiredAt: null
        }
      })
    ])
    const directory = mentionTestDirectory(store)

    expect((await directory.list()).map((agent) => agent.sessionId)).toEqual([ALPHA])
    expect(await directory.resolve('@bravo')).toMatchObject({
      ok: false,
      code: CODES.targetUnsupported
    })
    expect(await directory.resolve(`quirky_session_id:${BRAVO}`)).toMatchObject({
      ok: false,
      code: CODES.targetUnsupported
    })
  })
})
