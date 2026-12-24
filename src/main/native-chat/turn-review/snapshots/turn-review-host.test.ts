// The host's wiring from a send to a kept, deletable turn. Against the real host, journal and git,
// with the adapter the one double. The rig's Codex chat stands in for the reviewed agent.

import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../../../shared/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session-journal-types'
import { computeAgentSessionPayloadFingerprint } from '../../../../shared/agent-session-mutation-envelope'
import { codexProviderHandle } from '../../../../shared/agent-session-provider-handle-encoding'
import { agentJournalTurnBody } from '../../../../shared/agent-session-turn-record'
import { openTestAgentSessionRecordStore } from '../../../runtime/agent-session-record-store-test-harness'
import {
  turnChangesIdentity,
  turnChangesWithReverted
} from '../../agent-session-timeline/turn-changes-item'
import {
  closeTestJournalHostDatabases,
  openTestJournalHostDatabase
} from '../../agent-session-journal/journal-host-database-test-support'
import type {
  AgentSessionDispatchOutcome,
  StructuredAgentSessionAdapter
} from '../../agent-session-wire/structured-agent-session-adapter'
import { claudeAndCodexAgents } from '../../agent-session-wire/structured-agent-session-adapter-router-test-support'
import type { StructuredAgentSessionEventSink } from '../../agent-session-wire/structured-agent-session-event-sink'
import { StructuredAgentSessionHost } from '../../agent-session-wire/structured-agent-session-host'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION,
  HOST_TEST_THREAD,
  hostTestAttachParams,
  hostTestMessage,
  hostTestOperationId
} from '../../agent-session-wire/structured-agent-session-host-test-data'
import { startsWhenPublished } from '../../agent-session-wire/structured-agent-session-instant-start.test-support'
import { createStructuredAgentSessionLogger } from '../../agent-session-wire/structured-agent-session-logger'
import { FileChangeNotes } from '../revert/file-change-notes'
import { TURN_TREE_REFS_PREFIX } from './turn-tree-refs'
import { RETAINED_TURNS_PER_CHAT } from './turn-tree-retention'

vi.mock('./turn-review-chat', () => ({
  isTurnReviewChat: (provider: string) => provider === 'codex'
}))

const caller = { callerKey: 'desktop' }
const temps: string[] = []
let host: StructuredAgentSessionHost | null = null

afterEach(async () => {
  await host?.flushAllStreamedEvents()
  host = null
  closeTestJournalHostDatabases()
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function folder(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  temps.push(dir)
  return dir
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' })
}

/** A reviewed chat on a real host, journal and repository. */
async function reviewedChat() {
  const repo = await folder('quirky-turn-host-repo-')
  git(repo, 'init', '--quiet')
  git(repo, 'config', 'user.name', 'Quirky Test')
  git(repo, 'config', 'user.email', 'quirky@example.test')
  await writeFile(join(repo, 'app.ts'), 'one\n')
  git(repo, 'add', 'app.ts')
  git(repo, 'commit', '--quiet', '-m', 'base')
  const state = await folder('quirky-turn-host-state-')
  const store = await openTestAgentSessionRecordStore(state)
  let sink: StructuredAgentSessionEventSink | null = null
  const dispatch = vi.fn<StructuredAgentSessionAdapter['dispatch']>(
    async (): Promise<AgentSessionDispatchOutcome> => ({ state: 'admitted' })
  )
  const adapter = startsWhenPublished(
    {
      supportsCreate: () => true,
      supportsLocation: () => true,
      acquire: async (input) => {
        sink = input.events!
        return {
          process: {
            hostId: 'local',
            pid: 4100,
            processStartTimeMs: HOST_TEST_NOW,
            spawnToken: input.spawnToken
          },
          acquisitionGeneration: `generation-${input.fence}`,
          link: {
            linkId: `link-${input.fence}`,
            mintedAtFence: input.fence,
            observedAt: HOST_TEST_NOW,
            origin: 'created' as const,
            handle: codexProviderHandle(HOST_TEST_THREAD)
          }
        }
      },
      dispatch,
      cancelTurn: async () => ({ cancelled: false }),
      answerPrompt: async () => {},
      setOption: async () => {},
      releaseAcquisition: async () => true,
      closeSession: async () => true
    },
    () => host
  )
  const noteSent = vi.fn(async () => undefined)
  const startHost = (): StructuredAgentSessionHost => {
    host = new StructuredAgentSessionHost({
      agents: claudeAndCodexAgents(adapter),
      adapter,
      logger: createStructuredAgentSessionLogger(),
      store,
      journalDatabase: openTestJournalHostDatabase(state),
      claimKeyId: 'key',
      now: () => HOST_TEST_NOW,
      resolveWorkspacePath: async () => repo,
      probeOwner: async () => ({ outcome: 'exit-observed' }),
      attachFileChangeNote: (_sessionId, body) => ({
        body: { ...body, blocks: [{ type: 'text', text: 'Reverted: app.ts' }, ...body.blocks] },
        markSent: noteSent
      })
    })
    return host
  }
  /** The host quits and another starts over the same files, its startup cleanup done. */
  const restart = async (): Promise<StructuredAgentSessionHost> => {
    await host!.flushAllStreamedEvents()
    closeTestJournalHostDatabases()
    const next = startHost()
    await next.turnReview.drainPendingDeletes()
    return next
  }
  const notes = () => new FileChangeNotes(() => openTestJournalHostDatabase(state))
  const oweNote = () => notes().add(HOST_TEST_SESSION, 'one', ['src/a.ts'])
  const noteOwed = () =>
    notes().attach(HOST_TEST_SESSION, { kind: 'message', role: 'user', blocks: [] }) !== null
  startHost()
  expect(await host!.attach(caller, hostTestAttachParams(null))).toMatchObject({ ok: true })

  /** One send and the turn the agent runs for it, to its card. */
  const runTurn = async (turnId: string, content: string) => {
    const sends = dispatch.mock.calls.length
    const body = hostTestMessage(`write ${turnId}`)
    await host!.send(caller, {
      envelope: {
        sessionId: HOST_TEST_SESSION,
        clientOperationId: hostTestOperationId(),
        expectedRuntimeFence: store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence,
        payloadFingerprint: computeAgentSessionPayloadFingerprint({
          method: 'agentSession.send',
          sessionId: HOST_TEST_SESSION,
          fields: { body }
        })
      },
      body
    })
    await vi.waitFor(() => expect(noteSent).toHaveBeenCalledTimes(sends + 1), {
      timeout: 10_000
    })
    const sent = dispatch.mock.calls[sends]![0]
    expect(sent.body.blocks[0]).toEqual({ type: 'text', text: 'Reverted: app.ts' })
    const turn = { provider: 'codex', threadId: HOST_TEST_THREAD, turnId, ordinal: 0 } as const
    const running = {
      turnId,
      state: 'running',
      userItemId: agentJournalSubmissionKey(sent.clientMessageId),
      startedAt: HOST_TEST_NOW
    } as const
    await sink!.appendItem(turn, agentJournalTurnBody(running), {
      turnScope: AGENT_JOURNAL_THREAD_SCOPE
    })
    await writeFile(join(repo, 'app.ts'), content)
    await sink!.appendItem(
      { provider: 'quirky', clientMessageId: `shell-${turnId}` },
      {
        kind: 'tool-call',
        callId: `shell-${turnId}`,
        name: 'bash',
        input: { command: 'node generate.js' },
        state: 'completed'
      },
      { turnScope: { kind: 'turn', turnItemId: agentJournalItemKey(turn) } }
    )
    await sink!.appendItem(
      turn,
      agentJournalTurnBody({ ...running, state: 'completed', completedAt: HOST_TEST_NOW + 1 }),
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    await vi.waitFor(
      async () =>
        expect(
          await host!.readItemBody(
            HOST_TEST_SESSION,
            agentJournalItemKey({
              provider: 'quirky',
              clientMessageId: `turn-changes:${turnId}`
            })
          )
        ).toMatchObject({
          files: [{ path: 'app.ts', status: 'modified' }],
          review: { commandRan: true, otherWriters: [], reverted: [] }
        }),
      { timeout: 10_000 }
    )
    const card = await host!.readItemBody(
      HOST_TEST_SESSION,
      agentJournalItemKey({ provider: 'quirky', clientMessageId: `turn-changes:${turnId}` })
    )
    expect(card?.kind === 'turn-changes' && card.review?.viewOnly).toBeUndefined()
    expect(await host!.turnReview.readRetainedTurnTrees(HOST_TEST_SESSION, turnId)).toMatchObject({
      ok: true,
      prefix: ''
    })
  }

  return { repo, store, reviewHost: host!, runTurn, dispatch, restart, oweNote, noteOwed }
}

describe('a reviewed turn through the host', () => {
  it('sends with its note, cards each turn as revertible, and drops the refs with the chat', async () => {
    const { repo, reviewHost, runTurn, oweNote, noteOwed } = await reviewedChat()

    await runTurn('t1', 'one\ntwo\n')
    await runTurn('t2', 'one\ntwo\nthree\n')
    oweNote()

    await reviewHost.purgeConversation(HOST_TEST_SESSION, async () => {})

    expect(git(repo, 'for-each-ref', TURN_TREE_REFS_PREFIX)).toBe('')
    expect(await reviewHost.turnReview.readRetainedTurnTrees(HOST_TEST_SESSION, 't1')).toEqual({
      ok: false,
      reason: 'not-retained'
    })
    expect(noteOwed()).toBe(false)
  })
})

describe('purging a reviewed chat that does not finish', () => {
  const refs = (repo: string): string => git(repo, 'for-each-ref', TURN_TREE_REFS_PREFIX)

  async function chatOwingANote(options: { turns: 0 | 1 } = { turns: 1 }) {
    const chat = await reviewedChat()
    if (options.turns === 1) {
      await chat.runTurn('t1', 'one\ntwo\n')
    }
    chat.oweNote()
    const purge = () => chat.reviewHost.purgeConversation(HOST_TEST_SESSION, async () => {})
    const trees = () => host!.turnReview.readRetainedTurnTrees(HOST_TEST_SESSION, 't1')
    /** The purge commits, and the host stops before it can do anything more. */
    const stopAfterCommit = async (): Promise<void> => {
      const commit = chat.store.purgeConversation.bind(chat.store)
      vi.spyOn(chat.store, 'purgeConversation').mockImplementationOnce(async (sessionId) => {
        await commit(sessionId)
        throw new Error('stopped')
      })
      await expect(purge()).rejects.toThrow('stopped')
      expect(chat.store.getRecord(HOST_TEST_SESSION)).toBeNull()
    }
    return { ...chat, purge, trees, stopAfterCommit }
  }

  it('keeps the snapshots and the note when the purge failed', async () => {
    const { repo, store, purge, trees, restart, noteOwed } = await chatOwingANote()
    vi.spyOn(store, 'purgeConversation').mockRejectedValueOnce(new Error('disk full'))

    await expect(purge()).rejects.toThrow('disk full')
    expect(noteOwed()).toBe(true)
    await restart()

    expect(refs(repo)).not.toBe('')
    expect(await trees()).toMatchObject({ ok: true })
    expect(noteOwed()).toBe(true)
  })

  it('drops them on the next start when the host stopped after the chat was purged', async () => {
    const { repo, trees, stopAfterCommit, restart, noteOwed } = await chatOwingANote()

    await stopAfterCommit()
    expect(noteOwed()).toBe(true)
    await restart()

    expect(refs(repo)).toBe('')
    expect(await trees()).toEqual({ ok: false, reason: 'not-retained' })
    expect(noteOwed()).toBe(false)
  })

  it('drops them on the next start when the host stopped before the note was removed', async () => {
    const { repo, purge, restart, noteOwed } = await chatOwingANote()
    vi.spyOn(FileChangeNotes.prototype, 'forget').mockImplementationOnce(() => {
      throw new Error('stopped')
    })

    await purge()
    expect(noteOwed()).toBe(true)
    await restart()

    expect(noteOwed()).toBe(false)
    expect(refs(repo)).toBe('')
  })

  it('drops the note of a purged chat that has no snapshots', async () => {
    const { stopAfterCommit, restart, noteOwed } = await chatOwingANote({ turns: 0 })

    await stopAfterCommit()
    await restart()

    expect(noteOwed()).toBe(false)
  })

  it('keeps them for a chat whose record is there but cannot be read', async () => {
    const { repo, store, stopAfterCommit, restart, noteOwed } = await chatOwingANote()
    await stopAfterCommit()
    vi.spyOn(store, 'isSessionUnreadable').mockReturnValue(true)

    await restart()

    expect(refs(repo)).not.toBe('')
    expect(noteOwed()).toBe(true)
  })
})

describe('a turn older than the chat keeps', () => {
  const cardId = agentJournalItemKey(turnChangesIdentity('t1'))
  const quiet = () => new Promise((resolve) => setTimeout(resolve, 100))

  async function chatAboutToExpireATurn() {
    const chat = await reviewedChat()
    await chat.runTurn('t1', 'one\ntwo\n')
    const trees = await chat.reviewHost.turnReview.readRetainedTurnTrees(HOST_TEST_SESSION, 't1')
    if (!trees.ok) {
      throw new Error('the turn was not kept')
    }
    const { fromTree, toTree } = trees
    /** As many later turns as the chat keeps, which leaves no room for the first. */
    const expire = async (): Promise<void> => {
      for (let index = 0; index < RETAINED_TURNS_PER_CHAT; index += 1) {
        const later = { turnId: `later-${index}`, cwd: chat.repo, fromTree, toTree }
        expect(await host!.turnReview.retain(HOST_TEST_SESSION, later)).toBe(true)
      }
    }
    const journal = () => host!.conversationJournal(HOST_TEST_SESSION)
    const card = async () => (await journal()).item(cardId)!
    return { ...chat, expire, journal, card }
  }

  it('says so on its card, in place and without a word to anyone', async () => {
    const { reviewHost, dispatch, expire, journal, card } = await chatAboutToExpireATurn()
    const open = await journal()
    const written = (await card()).body
    if (written.kind !== 'turn-changes') {
      throw new Error('no card')
    }
    await open.appendItem(turnChangesIdentity('t1'), turnChangesWithReverted(written, ['app.ts']), {
      fence: 1,
      turnScope: (await card()).turnScope!
    })
    const attention: unknown[] = []
    reviewHost.subscribeTurnCompletions({
      id: 'attention',
      includePrompts: true,
      emit: (event) => attention.push(event)
    })
    const statuses: unknown[] = []
    reviewHost.subscribeStatus({ id: 'list', emit: (event) => statuses.push(event) })
    await quiet()
    const before = await card()
    const order = open.snapshot().items.map((item) => item.itemId)
    const activity = open.lastActivityAt()
    const listed = statuses.length
    const sends = dispatch.mock.calls.length

    await expire()
    await quiet()

    const after = await card()
    if (before.body.kind !== 'turn-changes') {
      throw new Error('no card')
    }
    expect(after.body).toEqual({
      ...before.body,
      review: { ...before.body.review!, viewOnly: 'expired', reverted: ['app.ts'] }
    })
    expect(after).toMatchObject({
      sequence: before.sequence,
      observedAt: before.observedAt,
      turnScope: before.turnScope
    })
    expect(open.snapshot().items.map((item) => item.itemId)).toEqual(order)
    expect(open.lastActivityAt()).toBe(activity)
    expect(open.runningTurn()).toBeNull()
    expect(attention).toEqual([])
    expect(statuses.slice(listed)).toEqual([])
    expect(dispatch).toHaveBeenCalledTimes(sends)
  }, 60_000)

  it('has its card marked after a restart when writing it failed', async () => {
    const { dispatch, restart, expire, journal, card } = await chatAboutToExpireATurn()
    const write = vi.spyOn(await journal(), 'appendResolvedItem')
    write.mockRejectedValue(new Error('disk full'))

    await expire()

    expect(write).toHaveBeenCalled()
    expect((await card()).body).not.toMatchObject({ review: { viewOnly: 'expired' } })
    expect(await host!.turnReview.readRetainedTurnTrees(HOST_TEST_SESSION, 't1')).toEqual({
      ok: false,
      reason: 'expired'
    })
    const sends = dispatch.mock.calls.length
    const next = await restart()

    await vi.waitFor(async () =>
      expect((await card()).body).toMatchObject({ review: { viewOnly: 'expired' } })
    )
    expect(next.loadedSessionIds()).toEqual([])
    expect(dispatch).toHaveBeenCalledTimes(sends)
  }, 60_000)
})
