import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { z } from 'zod'
import { CHAT_HANDLERS } from '../../../src/cli/handlers/chat'
import { RuntimeClient } from '../../../src/cli/runtime-client'
import { journalDatabasePath } from '../../../src/main/native-chat/agent-session-journal/journal-host-database'
import {
  createTrackedJournalOpener,
  liveTestJournalRows,
  openTestJournalHostDatabase,
  SAVED_BY_NEWER_QUIRKY
} from '../../../src/main/native-chat/agent-session-journal/journal-host-database-test-support'
import type { StructuredAgentSessionHost } from '../../../src/main/native-chat/agent-session-wire/structured-agent-session-host'
import { NO_STRUCTURED_AGENTS } from '../../../src/main/native-chat/agent-session-wire/structured-agent-session-adapter-router-test-support'
import { createStructuredAgentSessionLogger } from '../../../src/main/native-chat/agent-session-wire/structured-agent-session-logger'
import { seedTestAgentSessionRecordStore } from '../../../src/main/runtime/agent-session-record-store-test-harness'
import Database from '../../../src/main/sqlite/sync-database'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem,
  type AgentSessionJournalIdentity
} from '../../../src/shared/agent-session-journal-types'
import { computeAgentSessionPayloadFingerprint } from '../../../src/shared/agent-session-mutation-envelope'
import { claudeProviderHandle } from '../../../src/shared/agent-session-provider-handle-encoding'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../src/shared/agent-session-record.test-fixture'
import { HistoryParams } from '../../../src/shared/rpc-contract/structured-agent-session-params'
import { importReleaseCheckoutModule, materializeReleaseCheckout } from './release-checkout'

const DOWNGRADE = { ref: 'v2026.1208.0', commit: 'd020cf8cafa14440f35134b4222aa38b6469b873' }
const RECOVERY = { ref: 'v2026.1210.5', commit: '88626574b768603edd0642c124d801e4ef3b7a7c' }

type ReleaseSource = (path: string) => Promise<Record<string, unknown>>
const NOW = 1_800_000_000_000
const LEASE = agentSessionLeaseFixture({
  ownerProcess: null,
  reservedSpawnToken: null,
  claimStatus: 'released'
})
const RECORD = agentSessionRecordFixture(LEASE)
const IDENTITY: AgentSessionJournalIdentity = {
  sessionId: RECORD.sessionId,
  workspaceId: RECORD.location.workspaceId,
  hostId: RECORD.location.executionHostId,
  agent: 'claude',
  providerHandle: claudeProviderHandle('provider-session-alpha-1', null)
}
const HISTORY = { sessionId: IDENTITY.sessionId, direction: 'tail' } as const
const ORIGINAL = [
  { role: 'user', text: 'Where is the fixture report?' },
  { role: 'assistant', text: 'The fixture report is in notes.txt.' }
] as const

function message(role: AgentJournalMessageItem['role'], text: string): AgentJournalMessageItem {
  return { kind: 'message', role, blocks: [{ type: 'text', text }] }
}

async function releasedSource(release: typeof DOWNGRADE): Promise<ReleaseSource> {
  const checkout = await materializeReleaseCheckout(release.ref)
  expect(checkout.commit).toBe(release.commit)
  return (path: string) => importReleaseCheckoutModule(checkout, `src/${path}.ts`)
}

async function withReleasedHost(
  load: ReleaseSource,
  root: string,
  run: (host: StructuredAgentSessionHost) => Promise<void>
): Promise<void> {
  const [wire, persistence, sqlite] = await Promise.all([
    load('main/native-chat/agent-session-wire/structured-agent-session-host'),
    load('main/runtime/agent-session-record-store-test-harness'),
    load('main/native-chat/agent-session-journal/journal-host-database-test-support')
  ])
  const { StructuredAgentSessionHost: Host } = wire
  const { openTestAgentSessionRecordStore: openStore } = persistence
  const { openTestJournalHostDatabase: openDb, closeTestJournalHostDatabase: closeDb } = sqlite
  if (
    typeof Host !== 'function' ||
    typeof openStore !== 'function' ||
    typeof openDb !== 'function' ||
    typeof closeDb !== 'function'
  ) {
    throw new Error('Pinned release is missing a host or a persistence entry point')
  }
  const provider = vi.fn((): never => {
    throw new Error('History qualification must not use a provider')
  })
  try {
    // SAFETY: Both pinned constructors accept these dependencies; the case executes their host methods.
    const host = new (Host as typeof StructuredAgentSessionHost)({
      agents: NO_STRUCTURED_AGENTS,
      store: await openStore(root),
      journalDatabase: openDb(root),
      logger: createStructuredAgentSessionLogger(),
      claimKeyId: 'key-1',
      mintSpawnToken: provider,
      now: () => NOW,
      adapter: {
        open: provider,
        acquire: provider,
        dispatch: provider,
        cancelTurn: provider,
        answerPrompt: provider,
        setOption: provider
      }
    })
    try {
      await run(host)
    } finally {
      await host.flushAllStreamedEvents()
    }
    expect(provider).not.toHaveBeenCalled()
  } finally {
    closeDb(root)
  }
}

const PortableHistory = z.object({
  result: z.object({
    sessionId: z.string(),
    items: z.array(z.object({ kind: z.string(), role: z.string(), text: z.string() })),
    hasOlder: z.boolean()
  })
})

async function portableHistory(host: StructuredAgentSessionHost, root: string) {
  const client = new RuntimeClient(root, 60_000, null, null, 'unused-fixture-cli')
  const link = vi.spyOn(client, 'call').mockImplementation(async (method, params) => {
    expect(method).toBe('agentSession.history')
    const result = await host.history(HistoryParams.parse(params))
    return { id: 'history-fixture', ok: true, result, _meta: { runtimeId: 'fixture-host' } }
  })
  const output = vi.spyOn(console, 'log').mockImplementation(() => undefined)
  try {
    await CHAT_HANDLERS['chat history']({
      flags: new Map([['session', IDENTITY.sessionId]]),
      client,
      cwd: root,
      json: true
    })
    const line: unknown = output.mock.lastCall?.[0]
    if (typeof line !== 'string') {
      throw new Error('chat history --json did not print a JSON document')
    }
    return PortableHistory.parse(JSON.parse(line)).result
  } finally {
    output.mockRestore()
    link.mockRestore()
  }
}

function storedJournal(path: string) {
  const db = new Database(path, { readonly: true, fileMustExist: true })
  try {
    return {
      epochs: db.prepare('SELECT * FROM journal_sessions ORDER BY session_id').all(),
      rows: db.prepare('SELECT * FROM journal_rows ORDER BY session_id, epoch, seq').all(),
      owners: db.prepare('SELECT * FROM agent_session_records ORDER BY session_id').all()
    }
  } finally {
    db.close()
  }
}

function copyClosedJournal(source: string, root: string): string {
  mkdirSync(root)
  const path = journalDatabasePath(root)
  copyFileSync(source, path)
  return path
}

test(`${DOWNGRADE.ref} refuses the queued epoch; ${RECOVERY.ref} recovers the original history`, async () => {
  const isolated = mkdtempSync(join(tmpdir(), 'quirky-queue-history-recovery-'))
  const root = join(isolated, 'original')
  const journals = createTrackedJournalOpener()
  try {
    await seedTestAgentSessionRecordStore(root, {
      records: [{ ...RECORD, accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: root } }]
    })
    const original = await journals.open({ identity: IDENTITY, stateDirectory: root })
    for (const [ordinal, { role, text }] of ORIGINAL.entries()) {
      await original.appendItem(
        {
          provider: 'claude',
          sessionId: 'provider-session-alpha-1',
          uuid: `00000000-0000-4000-8000-00000000000${ordinal}`
        },
        message(role, text),
        { fence: LEASE.runtimeFence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    }
    await journals.closeAll()

    const downgrade = await releasedSource(DOWNGRADE)
    await withReleasedHost(downgrade, root, async (host) => {
      const prior = await host.history(HISTORY)
      expect(prior.page.items.map(({ body }) => body)).toMatchObject(
        ORIGINAL.map(({ role, text }) => message(role, text))
      )
    })

    const upgraded = await journals.open({ identity: IDENTITY, stateDirectory: root })
    const cursor = upgraded.cursor()
    await upgraded.queuedMessages.insert({
      messageId: 'held-v4-message',
      body: message('user', 'This draft must stay queued.'),
      fingerprint: 'fixture-queue-fingerprint',
      hostInstance: 'fixture-upgrade-host'
    })
    const rows = liveTestJournalRows(openTestJournalHostDatabase(root).db, IDENTITY.sessionId)
    expect(rows[0]).toMatchObject({ seq: 1 })
    expect(JSON.parse(rows[0]!.rowJson)).toMatchObject({ v: 4, epoch: cursor.epoch })
    await journals.closeAll()
    const path = journalDatabasePath(root)
    const upgradedBytes = readFileSync(path)
    const upgradedJournal = storedJournal(path)
    const downgradeCopy = join(isolated, 'downgrade')
    const downgradePath = copyClosedJournal(path, downgradeCopy)
    const recoveryCopy = join(isolated, 'recovery')
    const recoveryPath = copyClosedJournal(path, recoveryCopy)

    await withReleasedHost(downgrade, downgradeCopy, async (host) => {
      await expect(host.history(HISTORY)).rejects.toMatchObject(SAVED_BY_NEWER_QUIRKY)
      const body = message('user', 'A downgraded host must not record this.')
      await expect(
        host.send(
          { callerKey: 'fixture-client' },
          {
            envelope: {
              sessionId: IDENTITY.sessionId,
              clientOperationId: `${NOW}-00000000000000000000000000000001`,
              expectedRuntimeFence: LEASE.runtimeFence,
              payloadFingerprint: computeAgentSessionPayloadFingerprint({
                method: 'agentSession.send',
                sessionId: IDENTITY.sessionId,
                fields: { body }
              })
            },
            body
          }
        )
      ).resolves.toMatchObject({ ok: false, ...SAVED_BY_NEWER_QUIRKY })
    })
    expect(storedJournal(downgradePath)).toEqual(upgradedJournal)
    expect(readFileSync(downgradePath).equals(upgradedBytes)).toBe(false)
    expect(readFileSync(path).equals(upgradedBytes)).toBe(true)

    const recover = await releasedSource(RECOVERY)
    await withReleasedHost(recover, recoveryCopy, async (host) => {
      expect(await portableHistory(host, recoveryCopy)).toEqual({
        sessionId: IDENTITY.sessionId,
        hasOlder: false,
        items: ORIGINAL.map(({ role, text }) => ({ kind: 'message', role, text }))
      })
    })
    const recoveredJournal = storedJournal(recoveryPath)
    const preservedRows = []
    const appendedRows = []
    for (const row of recoveredJournal.rows) {
      if (row.epoch === cursor.epoch && row.seq === cursor.sequence + 1) {
        appendedRows.push(JSON.parse(String(row.row_json)))
      } else {
        preservedRows.push(row)
      }
    }
    expect({ ...recoveredJournal, rows: preservedRows }).toEqual(upgradedJournal)
    // This release records that it reopened a waiting queue, on the copy only.
    expect(appendedRows).toMatchObject([
      { kind: 'tombstone', queueReopen: true, seq: cursor.sequence + 1, fence: LEASE.runtimeFence }
    ])
    expect(readFileSync(path).equals(upgradedBytes)).toBe(true)

    const reopened = await journals.open({ identity: IDENTITY, stateDirectory: recoveryCopy })
    expect(reopened.cursor()).toEqual({ ...cursor, sequence: cursor.sequence + 1 })
    expect(reopened.queuedMessages.list()).toMatchObject([
      {
        messageId: 'held-v4-message',
        state: 'waiting',
        body: message('user', 'This draft must stay queued.')
      }
    ])
  } finally {
    await journals.closeAll()
    rmSync(isolated, { recursive: true, force: true })
  }
}, 180_000)
