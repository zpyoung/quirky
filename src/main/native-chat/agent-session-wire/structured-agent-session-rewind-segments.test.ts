import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session-journal-types'
import { AgentSessionJournal } from '../agent-session-journal/journal-store'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { agentJournalItemKey } from '../../../shared/agent-session-journal-item-key'
import { computeAgentSessionPayloadFingerprint } from '../../../shared/agent-session-mutation-envelope'
import type { AgentSessionRewindRedoBoundary } from '../../../shared/agent-session-rewind-redo'
import type { AgentSessionRecordStore } from '../../runtime/agent-session-record-store'
import { openTestAgentSessionRecordStore } from '../../runtime/agent-session-record-store-test-harness'
import { StructuredAgentSessionHost } from './structured-agent-session-host'
import { buildPendingHarnessHandoff } from '../harness-switch/harness-switch-handoff-delivery'
import { segmentOfItem } from '../harness-switch/segment-attribution'
import type {
  StructuredAgentSessionAdapter,
  StructuredAgentSessionAcquireInput,
  AgentSessionDispatchOutcome
} from './structured-agent-session-adapter'
import type { StructuredAgentSessionEventSink } from './structured-agent-session-event-sink'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION,
  HOST_TEST_THREAD,
  hostTestAttachParams,
  hostTestMessage,
  hostTestOperationId,
  resetHostTestOperationIds
} from './structured-agent-session-host-test-data'
import { openTestJournalHostDatabase } from '../agent-session-journal/journal-host-database-test-support'
import { createStructuredAgentSessionLogger } from './structured-agent-session-logger'
import {
  claudeProviderHandle,
  codexProviderHandle
} from '../../../shared/agent-session-provider-handle-encoding'
import { startsWhenPublished } from './structured-agent-session-instant-start.test-support'
import {
  AGENT_SESSION_SWITCH_HARNESS_METHOD,
  type AgentSessionSwitchHarnessParams
} from '../../../shared/rpc-contract/structured-agent-session-switch-params'
import { structuredAgentSessionPayloadFingerprint } from '../../../shared/structured-agent-session-mutation'
import { checkpointScopeRefPrefix } from '../checkpoints/rewind-checkpoint-budget'
import {
  captureIndexStoreRoot,
  scopeDirectoryPrefix
} from '../checkpoints/git-checkpoint-capture-index'
import { RewindCheckpointService } from '../checkpoints/rewind-checkpoint-service'
import { rewindCheckpointStorage } from '../checkpoints/rewind-checkpoint-storage'
import { expireJournalRewindUndo } from '../agent-session-journal/journal-rewind-undo'
import { claudeAndCodexAgents } from './structured-agent-session-adapter-router-test-support'

const caller = { callerKey: 'desktop' }
let clock = HOST_TEST_NOW
let directory: string
let store: AgentSessionRecordStore
let host: StructuredAgentSessionHost
let sink: StructuredAgentSessionEventSink
const rewind = vi.fn<NonNullable<StructuredAgentSessionAdapter['rewind']>>()
const recoverRewind = vi.fn<NonNullable<StructuredAgentSessionAdapter['recoverRewind']>>()

beforeEach(async () => {
  clock = HOST_TEST_NOW
  resetHostTestOperationIds()
  rewind.mockReset().mockResolvedValue({ ok: true })
  recoverRewind.mockReset().mockResolvedValue({ ok: true })
  directory = await mkdtemp(join(tmpdir(), 'quirky-rewind-segments-'))
  store = await openTestAgentSessionRecordStore(directory)
})
afterEach(async () => {
  await host.flushAllStreamedEvents()
  await rm(directory, { recursive: true, force: true })
})
async function params(
  itemId: string,
  epoch?: string,
  restoreFiles = false,
  redoOf?: AgentSessionRewindRedoBoundary
) {
  const expectedEpoch = epoch ?? (await host.journalSnapshot(HOST_TEST_SESSION)).cursor.epoch
  const fields = {
    itemId,
    expectedEpoch,
    ...(restoreFiles ? { restoreFiles } : {}),
    ...(redoOf ? { redoOf } : {})
  }
  return {
    ...fields,
    envelope: {
      sessionId: HOST_TEST_SESSION,
      clientOperationId: hostTestOperationId(),
      expectedRuntimeFence: store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence,
      payloadFingerprint: computeAgentSessionPayloadFingerprint({
        method: 'agentSession.rewind',
        sessionId: HOST_TEST_SESSION,
        fields
      })
    }
  }
}

describe('host rewind across harness segments', () => {
  const CLAUDE_SESSION = '11111111-1111-4111-8111-111111111111'
  const CLAUDE_HOME = { variable: 'CLAUDE_CONFIG_DIR', path: '/home/dev/.claude' }
  const CODEX_HOME = { variable: 'CODEX_HOME', path: '/home/dev/.codex' }
  const claudeKey = (uuid: string) =>
    agentJournalItemKey({ provider: 'claude', sessionId: CLAUDE_SESSION, uuid })
  const codexKey = (turnId: string) =>
    agentJournalItemKey({
      provider: 'codex',
      threadId: HOST_TEST_THREAD,
      turnId,
      ordinal: 0
    })
  const forkForRewind = vi.fn<NonNullable<StructuredAgentSessionAdapter['forkForRewind']>>()

  /** One host over both agents. `codexRewinds` decides whether Codex declares a native rewind. */
  async function openChat(startOn: 'claude' | 'codex', codexRewinds: boolean) {
    forkForRewind.mockReset().mockImplementation(async ({ record }) => ({
      ok: true,
      fork: {
        sessionId: '22222222-2222-4222-8222-222222222222',
        sourceSessionId: CLAUDE_SESSION,
        replacesSessionId: record.providerHandleChain.at(-1)?.handle.nativeId ?? CLAUDE_SESSION,
        materialized: true
      }
    }))
    const base = {
      supportsCreate: () => true,
      supportsLocation: () => true,
      acquire: async (input: StructuredAgentSessionAcquireInput) => {
        sink = input.events!
        const claude = input.identity.agent === 'claude'
        return {
          process: {
            hostId: 'local',
            pid: 4100,
            processStartTimeMs: HOST_TEST_NOW,
            spawnToken: input.spawnToken
          },
          acquisitionGeneration: `generation-${input.fence}`,
          link: {
            linkId: `link-${input.identity.agent}-${input.fence}`,
            mintedAtFence: input.fence,
            observedAt: HOST_TEST_NOW,
            origin: store.getRecord(HOST_TEST_SESSION)?.providerHandleChain.length
              ? ('resumed' as const)
              : ('created' as const),
            handle: claude
              ? claudeProviderHandle(CLAUDE_SESSION, 'answer-2')
              : codexProviderHandle(HOST_TEST_THREAD)
          }
        }
      },
      dispatch: vi.fn(async (): Promise<AgentSessionDispatchOutcome> => ({ state: 'admitted' })),
      cancelTurn: async () => ({ cancelled: false }),
      answerPrompt: async () => {},
      setOption: async () => {},
      releaseAcquisition: async () => true,
      closeSession: async () => true
    }
    const claudeAdapter = startsWhenPublished(
      { ...base, rewindSupport: () => ({ supported: true }), forkForRewind },
      () => host
    )
    const codexAdapter = startsWhenPublished(
      codexRewinds
        ? { ...base, rewindSupport: () => ({ supported: true }), rewind, recoverRewind }
        : base,
      () => host
    )
    host = new StructuredAgentSessionHost({
      agents: claudeAndCodexAgents({ claude: claudeAdapter, codex: codexAdapter }),
      logger: createStructuredAgentSessionLogger(),
      store,
      adapter: codexRewinds ? { ...claudeAdapter, rewind, recoverRewind } : claudeAdapter,
      journalDatabase: openTestJournalHostDatabase(directory),
      claimKeyId: 'key',
      now: () => clock,
      probeOwner: async () => ({ outcome: 'exit-observed' })
    })
    expect(
      await host.attach(
        caller,
        startOn === 'claude'
          ? hostTestAttachParams(null, {
              provider: 'claude',
              agent: 'claude',
              accountHome: CLAUDE_HOME,
              providerHandle: { kind: 'claude', sessionId: CLAUDE_SESSION, leafUuid: 'answer-2' }
            })
          : hostTestAttachParams(null)
      )
    ).toMatchObject({ ok: true })
  }

  const claudeTurn = (uuid: string, role: 'user' | 'assistant') =>
    sink.appendItem(
      { provider: 'claude', sessionId: CLAUDE_SESSION, uuid },
      { ...hostTestMessage(uuid), role },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  const codexTurn = (turnId: string, role: 'user' | 'assistant') =>
    sink.appendItem(
      { provider: 'codex', threadId: HOST_TEST_THREAD, turnId, ordinal: 0 },
      { ...hostTestMessage(turnId), role },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )

  async function switchTo(agent: 'claude' | 'codex') {
    const fields = { agent, interrupt: 'none' as const, carryPrompts: true }
    const call: AgentSessionSwitchHarnessParams = {
      envelope: {
        sessionId: HOST_TEST_SESSION,
        clientOperationId: hostTestOperationId(),
        expectedRuntimeFence: store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence,
        payloadFingerprint: structuredAgentSessionPayloadFingerprint({
          method: AGENT_SESSION_SWITCH_HARNESS_METHOD,
          sessionId: HOST_TEST_SESSION,
          fields
        })
      },
      ...fields
    }
    expect(
      await host.switchHarness(caller, call, {
        resolveAccountHome: async (id) => (id === 'claude' ? CLAUDE_HOME : CODEX_HOME),
        accountHomeResolves: async () => true
      })
    ).toMatchObject({ status: 'switched' })
  }

  async function texts() {
    return (await host.journalSnapshot(HOST_TEST_SESSION)).items.flatMap(({ body }) =>
      body.kind === 'message' && body.blocks[0]?.type === 'text' ? [body.blocks[0].text] : []
    )
  }

  /** A Claude chat with two turns that moved to Codex and ran two Codex turns there. */
  async function claudeThenCodex() {
    await openChat('claude', true)
    claudeTurn('prompt-1', 'user')
    claudeTurn('answer-1', 'assistant')
    claudeTurn('prompt-2', 'user')
    await host.flushStreamedEvents(HOST_TEST_SESSION)
    await switchTo('codex')
    codexTurn('codex-1', 'user')
    codexTurn('codex-1-reply', 'assistant')
    await host.flushStreamedEvents(HOST_TEST_SESSION)
  }

  it('returns to the earlier harness through its own rewind and drops the later segment', async () => {
    await claudeThenCodex()
    const result = await host.rewind(caller, await params(claudeKey('prompt-2')))
    expect(result).toMatchObject({ ok: true })
    expect(forkForRewind).toHaveBeenCalledWith(
      expect.objectContaining({ beforeMessage: { sessionId: CLAUDE_SESSION, uuid: 'prompt-2' } })
    )
    const record = store.getRecord(HOST_TEST_SESSION)!
    expect(record.provider).toBe('claude')
    expect(record.dormantSegments ?? []).toEqual([])
    expect(record.pendingHandoff).toBeUndefined()
    expect(await texts()).toEqual(['prompt-1', 'answer-1'])
    expect(
      (await host.journalSnapshot(HOST_TEST_SESSION)).items.map((i) => i.body.kind)
    ).not.toContain('switch')
  })

  it('refuses a stale epoch before moving the chat off its harness', async () => {
    await claudeThenCodex()
    const before = store.getRecord(HOST_TEST_SESSION)!
    expect(
      await host.rewind(caller, await params(claudeKey('prompt-2'), 'old-epoch'))
    ).toMatchObject({ ok: false, refusal: { rewindReason: 'stale-epoch' } })
    expect(store.getRecord(HOST_TEST_SESSION)).toEqual(before)
  })

  it('rewinds a single-harness chat by starting fresh with only the retained history', async () => {
    await openChat('codex', false)
    codexTurn('turn-1', 'user')
    codexTurn('turn-1-reply', 'assistant')
    codexTurn('turn-2', 'user')
    codexTurn('turn-2-reply', 'assistant')
    await host.flushStreamedEvents(HOST_TEST_SESSION)
    const request = await params(codexKey('turn-2'))
    const outcome = await host.rewind(caller, request)
    expect(outcome).toMatchObject({ ok: true })
    expect(await texts()).toEqual(['turn-1', 'turn-1-reply'])
    const record = store.getRecord(HOST_TEST_SESSION)!
    expect(record.providerHandleChain).toEqual([])
    expect(record.pendingHandoff).toMatchObject({
      kind: 'full',
      untilItemId: codexKey('turn-1-reply')
    })
    expect(rewind).not.toHaveBeenCalled()
    expect(await host.rewind(caller, request)).toMatchObject({ ok: true, replayed: true })
  })

  it.each(['unchanged', 'changed'] as const)(
    'undoes a portable rewind and redoes it only with an %s journal',
    async (journalState) => {
      await openChat('codex', false)
      codexTurn('turn-1', 'user')
      codexTurn('turn-1-reply', 'assistant')
      codexTurn('turn-2', 'user')
      codexTurn('turn-2-reply', 'assistant')
      await host.flushStreamedEvents(HOST_TEST_SESSION)
      const request = await params(codexKey('turn-2'))
      expect(await host.rewind(caller, request)).toMatchObject({ ok: true })
      expect(await texts()).toEqual(['turn-1', 'turn-1-reply'])

      const sessionId = HOST_TEST_SESSION
      const operationId = request.envelope.clientOperationId
      expect(await host.undoRewind({ sessionId, action: 'status' })).toEqual({
        ok: true,
        operationId,
        fileRestore: null,
        statusCursor: (await host.journalSnapshot(sessionId)).cursor
      })
      expect(
        await host.undoRewind({ sessionId, action: 'restore', operationId: 'different-rewind' })
      ).toEqual({
        ok: false,
        reason: 'stale-epoch'
      })
      const undone = await host.undoRewind({ sessionId, action: 'restore', operationId })
      if (!undone.ok || !undone.redo) {
        throw new Error('expected the verified redo offer')
      }
      expect(await texts()).toEqual(['turn-1', 'turn-1-reply', 'turn-2', 'turn-2-reply'])
      expect(store.getRecord(sessionId)?.pendingHandoff).toMatchObject({
        untilItemId: codexKey('turn-2-reply')
      })
      expect(await host.undoRewind({ sessionId, action: 'restore', operationId })).toEqual({
        ok: false,
        reason: 'undo-unavailable'
      })
      const redoRequest = await params(
        undone.redo.itemId,
        undone.redo.expectedEpoch,
        undone.redo.restoreFiles,
        undone.redo.redoOf
      )
      if (journalState === 'changed') {
        const journal = await host.conversationJournal(sessionId)
        await journal.appendItem(
          { provider: 'quirky', clientMessageId: 'new-work' },
          hostTestMessage('A new message since undo'),
          {
            fence: redoRequest.envelope.expectedRuntimeFence,
            turnScope: AGENT_JOURNAL_THREAD_SCOPE
          }
        )
        expect(await host.rewind(caller, redoRequest)).toMatchObject({
          ok: false,
          refusal: { details: { rewindReason: 'stale-epoch' } }
        })
        expect(await texts()).toEqual([
          'turn-1',
          'turn-1-reply',
          'turn-2',
          'turn-2-reply',
          'A new message since undo'
        ])
        return
      }
      expect(await host.rewind(caller, redoRequest)).toMatchObject({ ok: true })
      expect(await texts()).toEqual(['turn-1', 'turn-1-reply'])
      expect(rewind).not.toHaveBeenCalled()
      expect(await host.undoRewind({ sessionId, action: 'status' })).toEqual({
        ok: true,
        operationId: redoRequest.envelope.clientOperationId,
        fileRestore: null,
        statusCursor: (await host.journalSnapshot(sessionId)).cursor
      })
    }
  )

  it('retires a chat checkpoints only when its permanent delete commits', async () => {
    await openChat('codex', false)
    const sessionId = HOST_TEST_SESSION
    const siblingId = 'sibling-chat'
    const cwd = join(directory, 'workspace')
    await mkdir(cwd)
    const git = promisify(execFile)
    await git('git', ['init', '-b', 'main'], { cwd })
    await git(
      'git',
      [
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.com',
        'commit',
        '--allow-empty',
        '-m',
        'initial'
      ],
      { cwd }
    )
    const database = openTestJournalHostDatabase(directory)
    const storage = rewindCheckpointStorage(database)
    const checkpoints = new RewindCheckpointService(storage, createStructuredAgentSessionLogger())
    await checkpoints.captureTurnBaseline({ sessionId, itemId: codexKey('turn-1'), cwd })
    await checkpoints.captureTurnBaseline({ sessionId: siblingId, itemId: 'sibling-turn', cwd })
    const refsOf = async (id: string) =>
      (await git('git', ['for-each-ref', checkpointScopeRefPrefix(id)], { cwd })).stdout
    const rowsOf = (id: string) => storage.read({ kind: 'list-session', sessionId: id })
    expect(await refsOf(sessionId)).not.toBe('')
    expect(await rowsOf(sessionId)).not.toEqual([])

    await host.close(sessionId, 'user-close')
    expect(await refsOf(sessionId)).not.toBe('')
    expect(await rowsOf(sessionId)).not.toEqual([])

    vi.spyOn(store, 'purgeConversation').mockRejectedValueOnce(new Error('journal commit failed'))
    await expect(host.purgeConversation(sessionId, async () => {})).rejects.toThrow(
      'journal commit failed'
    )
    expect(store.getRecord(sessionId)).not.toBeNull()
    expect(await refsOf(sessionId)).not.toBe('')
    expect(await rowsOf(sessionId)).not.toEqual([])
    expect(
      database.db
        .prepare('SELECT 1 FROM journal_checkpoint_retirements WHERE session_id = ?')
        .get(sessionId)
    ).toBeUndefined()

    await host.purgeConversation(sessionId, async () => {})
    expect(store.getRecord(sessionId)).toBeNull()
    expect(await refsOf(sessionId)).toBe('')
    expect(await rowsOf(sessionId)).toEqual([])
    expect(await refsOf(siblingId)).not.toBe('')
    expect(await rowsOf(siblingId)).not.toEqual([])
  })

  describe('a chat whose checkpoints must be retired from a scratch repository', () => {
    async function scratchChats() {
      await openChat('codex', false)
      const sessionId = HOST_TEST_SESSION
      const siblingId = 'sibling-chat'
      const cwd = join(directory, 'workspace')
      await mkdir(cwd)
      const git = promisify(execFile)
      await git('git', ['init', '-b', 'main'], { cwd })
      await git(
        'git',
        [
          '-c',
          'user.name=Test',
          '-c',
          'user.email=test@example.com',
          'commit',
          '--allow-empty',
          '-m',
          'initial'
        ],
        { cwd }
      )
      const database = openTestJournalHostDatabase(directory)
      const storage = rewindCheckpointStorage(database)
      const checkpoints = new RewindCheckpointService(storage, createStructuredAgentSessionLogger())
      await checkpoints.captureTurnBaseline({ sessionId, itemId: codexKey('turn-1'), cwd })
      await checkpoints.captureTurnBaseline({ sessionId: siblingId, itemId: 'sibling-turn', cwd })
      const indexRoot = captureIndexStoreRoot(join(cwd, '.git'))
      await mkdir(indexRoot, { recursive: true })
      const strayRef = (id: string) => `${checkpointScopeRefPrefix(id)}stray`
      const strayIndex = (id: string) =>
        join(indexRoot, `${scopeDirectoryPrefix(checkpointScopeRefPrefix(id))}stray`)
      for (const id of [sessionId, siblingId]) {
        await git('git', ['update-ref', strayRef(id), 'HEAD'], { cwd })
        await mkdir(strayIndex(id))
      }
      return {
        sessionId,
        siblingId,
        storage,
        database,
        refsOf: async (id: string) =>
          (await git('git', ['for-each-ref', checkpointScopeRefPrefix(id)], { cwd })).stdout,
        indexesOf: async (id: string) =>
          (await readdir(indexRoot)).filter((entry) =>
            entry.startsWith(scopeDirectoryPrefix(checkpointScopeRefPrefix(id)))
          ),
        statusesOf: async (id: string) =>
          (await storage.read({ kind: 'list-session', sessionId: id })).map((row) => row.status)
      }
    }
    const freshCleaner = (storage: ReturnType<typeof rewindCheckpointStorage>) =>
      new RewindCheckpointService(storage, createStructuredAgentSessionLogger())

    it('finishes a retirement that a crash interrupted after the purge committed', async () => {
      const chats = await scratchChats()
      const { sessionId, siblingId, storage, refsOf, indexesOf, statusesOf } = chats
      const commitPurge = store.purgeConversation.bind(store)
      // the process dies right after the purge commits, before any checkpoint cleanup ran
      vi.spyOn(store, 'purgeConversation').mockImplementationOnce(async (id) => {
        await commitPurge(id)
        throw new Error('process died')
      })
      await expect(host.purgeConversation(sessionId, async () => {})).rejects.toThrow(
        'process died'
      )
      expect(store.getRecord(sessionId)).toBeNull()
      expect(await refsOf(sessionId)).not.toBe('')
      expect(await indexesOf(sessionId)).not.toEqual([])
      expect(await statusesOf(sessionId)).toEqual(['deleting'])
      expect(await statusesOf(siblingId)).toEqual(['ready'])

      await freshCleaner(storage).drainDeletingCheckpoints()
      expect(await refsOf(sessionId)).toBe('')
      expect(await indexesOf(sessionId)).toEqual([])
      expect(await statusesOf(sessionId)).toEqual([])
      expect(await refsOf(siblingId)).not.toBe('')
      expect(await indexesOf(siblingId)).not.toEqual([])
      expect(await statusesOf(siblingId)).toEqual(['ready'])
      expect(
        chats.database.db
          .prepare('SELECT COUNT(*) AS count FROM journal_checkpoint_retirements')
          .get()
      ).toEqual({ count: 0 })
    })

    it('never sweeps a scope for rows that ordinary pruning or an older build left deleting', async () => {
      const { sessionId, siblingId, storage, refsOf, indexesOf, statusesOf } = await scratchChats()
      await storage.write({ kind: 'mark-deleting', sessionId, capturedAt: Date.now() })

      await freshCleaner(storage).drainDeletingCheckpoints()
      expect(await statusesOf(sessionId)).toEqual([])
      expect(await refsOf(sessionId)).toContain('stray')
      expect(await indexesOf(sessionId)).not.toEqual([])
      expect(await refsOf(siblingId)).not.toBe('')
      expect(await indexesOf(siblingId)).not.toEqual([])
    })
  })

  it.each(['undo', 'expire', 'purge'] as const)('keeps checkpoints until %s', async (mode) => {
    await openChat('codex', false)
    const sessionId = HOST_TEST_SESSION
    const itemId = codexKey('turn-2')
    const cwd = join(directory, 'workspace')
    await mkdir(cwd)
    const git = promisify(execFile)
    await git('git', ['init', '-b', 'main'], { cwd })
    await git(
      'git',
      [
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.com',
        'commit',
        '--allow-empty',
        '-m',
        'initial'
      ],
      { cwd }
    )
    const file = join(cwd, 'work.txt')
    await writeFile(file, 'before the turn')
    const database = openTestJournalHostDatabase(directory)
    const storage = rewindCheckpointStorage(database)
    const checkpoints = new RewindCheckpointService(storage, createStructuredAgentSessionLogger())
    await checkpoints.captureTurnBaseline({ sessionId, itemId, cwd })
    await writeFile(file, 'after the turn')
    codexTurn('turn-1', 'user')
    codexTurn('turn-2', 'user')
    codexTurn('turn-2-reply', 'assistant')
    await host.flushStreamedEvents(sessionId)
    const request = await params(itemId, undefined, true)
    const action = {
      sessionId,
      action: 'restore' as const,
      operationId: request.envelope.clientOperationId,
      fileRestoreDirectory: cwd
    }
    expect(await host.rewind(caller, request)).toMatchObject({
      ok: true,
      value: { filesRestored: true }
    })
    expect(await readFile(file, 'utf8')).toBe('before the turn')
    expect((await storage.read({ kind: 'lookup', sessionId, itemId }))?.status).toBe('ready')
    if (mode === 'purge') {
      const refPrefix = checkpointScopeRefPrefix(sessionId)
      const listRefs = () => git('git', ['for-each-ref', refPrefix], { cwd })
      expect((await listRefs()).stdout).toContain(refPrefix)
      await host.purgeConversation(sessionId, async () => {})
      expect((await listRefs()).stdout).toBe('')
      expect(await storage.read({ kind: 'list-session', sessionId })).toEqual([])
      expect(await readFile(file, 'utf8')).toBe('before the turn')
      return
    }
    if (mode === 'expire') {
      expect(expireJournalRewindUndo(database, sessionId)).toBe(false)
      const journal = await host.conversationJournal(sessionId)
      const beforeActivity = journal.cursor()
      const afterActivity = await journal.appendQueueResume(
        store.getRecord(sessionId)!.lease.runtimeFence
      )
      expect(afterActivity).toEqual({
        epoch: beforeActivity.epoch,
        sequence: beforeActivity.sequence + 1
      })
      expect(expireJournalRewindUndo(database, sessionId)).toBe(true)
      await checkpoints.drainDeletingCheckpoints()
      expect(await storage.read({ kind: 'list-session', sessionId })).toEqual([])
      expect(await host.undoRewind({ sessionId, action: 'status' })).toEqual({
        ok: false,
        reason: 'undo-unavailable',
        statusCursor: afterActivity
      })
      expect(await host.undoRewind({ sessionId, action: 'status' }, false)).toEqual({
        ok: false,
        reason: 'undo-unavailable'
      })
      expect(await host.undoRewind(action)).toEqual({ ok: false, reason: 'undo-unavailable' })
      expect(await texts()).toEqual(['turn-1'])
      expect(await readFile(file, 'utf8')).toBe('before the turn')
      return
    }
    const { operationId } = action
    const fileRestore = {
      workspaceId: store.getRecord(sessionId)!.location.workspaceId,
      directory: cwd
    }
    expect(await host.undoRewind({ sessionId, action: 'status' })).toEqual({
      ok: true,
      operationId,
      fileRestore,
      statusCursor: (await host.journalSnapshot(sessionId)).cursor
    })
    expect(await host.undoRewind({ sessionId, action: 'status' }, false)).toEqual({
      ok: false,
      reason: 'unsupported'
    })
    for (const unproven of [
      { sessionId, action: 'restore' as const, operationId },
      { ...action, fileRestoreDirectory: join(cwd, 'other') }
    ]) {
      expect(await host.undoRewind(unproven)).toEqual({
        ok: false,
        reason: 'checkpoint-unavailable'
      })
      expect(await readFile(file, 'utf8')).toBe('before the turn')
      expect(await texts()).toEqual(['turn-1'])
    }

    database.db.exec(`CREATE TRIGGER reject_undo_cut BEFORE INSERT ON journal_rows
      WHEN json_extract(NEW.row_json, '$.reason') = 'handle_forked'
      BEGIN SELECT RAISE(ABORT, 'journal unavailable'); END`)
    try {
      expect(await host.undoRewind(action)).toEqual({ ok: false, reason: 'file-restore-failed' })
      expect(await readFile(file, 'utf8')).toBe('before the turn')
      expect(await texts()).toEqual(['turn-1'])
    } finally {
      database.db.exec('DROP TRIGGER reject_undo_cut')
    }
    const undone = await host.undoRewind(action)
    if (!undone.ok || !undone.redo) {
      throw new Error('expected a redo offer for the restored files and transcript')
    }
    expect(await readFile(file, 'utf8')).toBe('after the turn')
    expect(await texts()).toEqual(['turn-1', 'turn-2', 'turn-2-reply'])
    expect((await storage.read({ kind: 'lookup', sessionId, itemId }))?.status).toBe('ready')
    expect(undone.redo.restoreFiles).toBe(true)
    expect(undone.fileRestore).toEqual(fileRestore)
    const mismatched = { ...undone.redo.redoOf, fileRestoreDirectory: join(cwd, 'other') }
    expect(
      await host.rewind(caller, await params(itemId, undone.redo.expectedEpoch, true, mismatched))
    ).toMatchObject({
      ok: false,
      refusal: { details: { rewindReason: 'checkpoint-unavailable' } }
    })
    expect(await readFile(file, 'utf8')).toBe('after the turn')
    expect(await texts()).toEqual(['turn-1', 'turn-2', 'turn-2-reply'])
    expect(
      await host.rewind(
        caller,
        await params(
          undone.redo.itemId,
          undone.redo.expectedEpoch,
          undone.redo.restoreFiles,
          undone.redo.redoOf
        )
      )
    ).toMatchObject({ ok: true, value: { filesRestored: true } })
    expect(await readFile(file, 'utf8')).toBe('before the turn')
    expect(await texts()).toEqual(['turn-1'])
  })

  it('retains the original handle and transcript when the portable cut cannot commit', async () => {
    await openChat('codex', false)
    codexTurn('turn-1', 'user')
    codexTurn('turn-2', 'user')
    await host.flushStreamedEvents(HOST_TEST_SESSION)
    const previous = store.getRecord(HOST_TEST_SESSION)!.providerHandleChain
    const db = openTestJournalHostDatabase(directory).db
    db.exec(`CREATE TRIGGER reject_portable_cut BEFORE INSERT ON journal_rows
              WHEN json_extract(NEW.row_json, '$.reason') = 'handle_forked'
              BEGIN SELECT RAISE(ABORT, 'journal unavailable'); END`)
    try {
      await expect(host.rewind(caller, await params(codexKey('turn-2')))).rejects.toThrow(
        'journal unavailable'
      )
    } finally {
      db.exec('DROP TRIGGER reject_portable_cut')
    }
    expect(await texts()).toEqual(['turn-1', 'turn-2'])
    expect(store.getRecord(HOST_TEST_SESSION)!.providerHandleChain).toEqual(previous)
  })

  it('starts a harness without native rewind fresh, owed the history up to the turn', async () => {
    await openChat('codex', false)
    codexTurn('turn-1', 'user')
    codexTurn('turn-1-reply', 'assistant')
    codexTurn('turn-2', 'user')
    await host.flushStreamedEvents(HOST_TEST_SESSION)
    await switchTo('claude')
    claudeTurn('claude-1', 'user')
    await host.flushStreamedEvents(HOST_TEST_SESSION)
    const originalSegment = store.getRecord(HOST_TEST_SESSION)!.dormantSegments![0]!.segmentId

    const result = await host.rewind(caller, await params(codexKey('turn-2')))

    expect(result).toMatchObject({ ok: true })
    const record = store.getRecord(HOST_TEST_SESSION)!
    expect(record).toMatchObject({ provider: 'codex', liveSegmentId: originalSegment })
    expect(record.providerHandleChain).toEqual([])
    expect(record.dormantSegments ?? []).toEqual([])
    const { items } = await host.journalSnapshot(HOST_TEST_SESSION)
    expect(await texts()).toEqual(['turn-1', 'turn-1-reply'])
    const row = items.at(-1)
    expect(row?.body).toMatchObject({
      kind: 'switch',
      origin: 'rewind',
      toAgent: 'codex',
      handoff: { state: 'pending' }
    })
    expect(record.pendingHandoff).toEqual({
      switchItemId: row?.itemId,
      kind: 'full',
      sinceItemId: null,
      untilItemId: codexKey('turn-1-reply'),
      carriedPrompts: [],
      planDraft: null
    })
  })

  it('keeps the turns a fresh rewind retains on the harness it returned to', async () => {
    await openChat('codex', false)
    codexTurn('turn-1', 'user')
    codexTurn('turn-1-reply', 'assistant')
    codexTurn('turn-2', 'user')
    await host.flushStreamedEvents(HOST_TEST_SESSION)
    await switchTo('claude')
    claudeTurn('claude-1', 'user')
    await host.flushStreamedEvents(HOST_TEST_SESSION)

    expect(await host.rewind(caller, await params(codexKey('turn-2')))).toMatchObject({ ok: true })

    const record = store.getRecord(HOST_TEST_SESSION)!
    const { items } = await host.journalSnapshot(HOST_TEST_SESSION)
    expect(items.at(-1)?.body).toMatchObject({
      kind: 'switch',
      fromAgent: 'codex',
      toAgent: 'codex',
      fromSegmentId: record.liveSegmentId,
      toSegmentId: record.liveSegmentId
    })
    expect(segmentOfItem(items, record, codexKey('turn-1-reply'))).toMatchObject({
      agent: 'codex',
      live: true
    })
    const handoff = buildPendingHarnessHandoff({
      items,
      pending: record.pendingHandoff!,
      agent: 'codex',
      model: undefined,
      transcriptPath: '/tmp/full.md'
    })
    expect(handoff.text).toContain('Codex: turn-1-reply')
    expect(handoff.text).not.toContain('Claude:')
  })

  it('drops a dormant segment of the target harness that started after the target turn', async () => {
    await openChat('claude', true)
    claudeTurn('prompt-1', 'user')
    claudeTurn('answer-1', 'assistant')
    claudeTurn('prompt-2', 'user')
    await host.flushStreamedEvents(HOST_TEST_SESSION)
    await switchTo('codex')
    codexTurn('codex-1', 'user')
    await host.flushStreamedEvents(HOST_TEST_SESSION)
    await switchTo('claude')
    claudeTurn('prompt-3', 'user')
    await host.flushStreamedEvents(HOST_TEST_SESSION)
    expect(store.getRecord(HOST_TEST_SESSION)).toMatchObject({ provider: 'claude' })
    expect(
      store.getRecord(HOST_TEST_SESSION)!.dormantSegments?.map((segment) => segment.provider)
    ).toEqual(['codex'])

    expect(await host.rewind(caller, await params(claudeKey('prompt-2')))).toMatchObject({
      ok: true
    })

    const record = store.getRecord(HOST_TEST_SESSION)!
    expect(record.provider).toBe('claude')
    expect(record.dormantSegments ?? []).toEqual([])
    expect(record.pendingHandoff).toBeUndefined()
    expect(await texts()).toEqual(['prompt-1', 'answer-1'])
    expect(
      (await host.journalSnapshot(HOST_TEST_SESSION)).items.map((i) => i.body.kind)
    ).not.toContain('switch')
  })

  it('leaves the chat on its segments and its journal untouched when the target harness refuses', async () => {
    await claudeThenCodex()
    const before = store.getRecord(HOST_TEST_SESSION)!
    const journalBefore = (await host.journalSnapshot(HOST_TEST_SESSION)).items
    const { db } = openTestJournalHostDatabase(directory)
    const readEpochs = db.prepare(
      'SELECT DISTINCT epoch FROM journal_rows WHERE session_id = ? ORDER BY epoch'
    )
    const epochsBefore = readEpochs.all(HOST_TEST_SESSION)
    forkForRewind.mockResolvedValueOnce({ ok: false, reason: 'provider-refused' })

    expect(await host.rewind(caller, await params(claudeKey('prompt-2')))).toMatchObject({
      ok: false
    })

    const record = store.getRecord(HOST_TEST_SESSION)!
    expect(record).toMatchObject({
      provider: before.provider,
      liveSegmentId: before.liveSegmentId,
      accountHome: before.accountHome
    })
    expect(record.providerHandleChain).toEqual(before.providerHandleChain)
    expect(record.dormantSegments).toEqual(before.dormantSegments)
    expect(record.pendingHandoff).toEqual(before.pendingHandoff)
    expect((await host.journalSnapshot(HOST_TEST_SESSION)).items).toEqual(journalBefore)
    expect(
      db
        .prepare('SELECT archive_epoch FROM journal_rewind_undo WHERE session_id = ?')
        .all(HOST_TEST_SESSION)
    ).toEqual([])
    expect(readEpochs.all(HOST_TEST_SESSION)).toEqual(epochsBefore)
  })

  it('puts a chat back on its segments when the journal cut of a fresh rewind fails', async () => {
    await openChat('codex', false)
    codexTurn('turn-1', 'user')
    codexTurn('turn-1-reply', 'assistant')
    codexTurn('turn-2', 'user')
    await host.flushStreamedEvents(HOST_TEST_SESSION)
    await switchTo('claude')
    claudeTurn('claude-1', 'user')
    await host.flushStreamedEvents(HOST_TEST_SESSION)
    const before = store.getRecord(HOST_TEST_SESSION)!
    const journalBefore = (await host.journalSnapshot(HOST_TEST_SESSION)).items
    const cut = vi
      .spyOn(AgentSessionJournal.prototype, 'replaceEpochItems')
      .mockRejectedValueOnce(new Error('journal cut failed'))

    const outcome = await host.rewind(caller, await params(codexKey('turn-2'))).catch(() => null)
    expect(cut).toHaveBeenCalledOnce()
    cut.mockRestore()

    expect(outcome?.ok ?? false).toBe(false)
    const record = store.getRecord(HOST_TEST_SESSION)!
    expect(record).toMatchObject({
      provider: 'claude',
      liveSegmentId: before.liveSegmentId
    })
    expect(record.providerHandleChain).toEqual(before.providerHandleChain)
    expect(record.dormantSegments).toEqual(before.dormantSegments)
    expect(record.pendingHandoff).toEqual(before.pendingHandoff)
    expect((await host.journalSnapshot(HOST_TEST_SESSION)).items).toEqual(journalBefore)
  })

  it('rewinds a native harness through its own rewind when the target is on its segment', async () => {
    await openChat('codex', true)
    codexTurn('turn-1', 'user')
    codexTurn('turn-2', 'user')
    await host.flushStreamedEvents(HOST_TEST_SESSION)
    await switchTo('claude')
    claudeTurn('claude-1', 'user')
    await host.flushStreamedEvents(HOST_TEST_SESSION)
    expect(await host.rewind(caller, await params(codexKey('turn-2')))).toMatchObject({ ok: true })
    expect(rewind).toHaveBeenCalledOnce()
    expect(store.getRecord(HOST_TEST_SESSION)).toMatchObject({ provider: 'codex' })
    expect(store.getRecord(HOST_TEST_SESSION)?.dormantSegments ?? []).toEqual([])
    expect(await texts()).toEqual(['turn-1'])
  })
})
