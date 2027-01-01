// A write the worker is parked on, answered away from the chat: the real host, broker and worker.

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { bindPluginApprovalAttention } from '../needs-you/plugin-approval-brokers'
import { getNeedsYouLedger, setNeedsYouLedger } from '../needs-you/needs-you-ledger'
import {
  bindNeedsYouPluginApprovals,
  pluginApprovalAttention
} from '../needs-you/sources/plugin-approval'
import { sourceTestLedger } from '../needs-you/sources/source-test-ledger.test-fixture'
import { parseHoldKey } from '../../shared/avatar/avatar-hold-keys'
import { testState } from '../persistence-test-harness'
import { PluginOwnerApprovalBroker } from '../plugins/plugin-owner-approvals'
import { peekOpenedAgentSessionRecordStore } from '../runtime/agent-session-record-store-slot'
import Database from '../sqlite/sync-database'
import { openDurableChatHost, type DurableChatHost } from './durable-chat.test-support'

vi.mock('electron', () => ({ app: { getPath: () => testState.dir } }))

const SESSION = 'session-durable'
const WAIT = { timeout: 20_000, interval: 25 }

let host: DurableChatHost
let broker: PluginOwnerApprovalBroker
let disposeLedger: () => void
/** Where the chat's work is saved, which a host that quit no longer says. */
let folder: string

/** The Needs You side of a host process; calling it again is what a restart finds on disk. */
function bindNeedsYou(): void {
  broker = new PluginOwnerApprovalBroker()
  bindNeedsYouPluginApprovals(host.runtime, broker)
  bindPluginApprovalAttention(host.runtime, pluginApprovalAttention(host.runtime, broker))
}

beforeEach(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  host = await openDurableChatHost()
  const { ledger, dispose } = sourceTestLedger()
  disposeLedger = dispose
  setNeedsYouLedger(ledger)
  bindNeedsYou()
  host.startPlugins()
  await host.approve()
})

afterEach(async () => {
  await host.dispose()
  setNeedsYouLedger(null)
  disposeLedger()
})

const saved = (name: string): string => join(folder, name)
const schedule = (): { state: string; at?: number } =>
  JSON.parse(readFileSync(saved('schedule.json'), 'utf8'))

/** Has the chat ask for a write, and answers with the file once its worker waits for the answer. */
async function parkWrite(): Promise<string> {
  const { worktree, path } = host.folderWorkspace()
  await host.createChat(SESSION, worktree, { text: 'plan: write:note.txt=from the worker' })
  await vi.waitFor(() => {
    expect(question()).toBeDefined()
    folder = host.conversationFolder(SESSION)
    expect(schedule()).toMatchObject({ state: 'waiting', at: expect.any(Number) })
  }, WAIT)
  return join(path, 'note.txt')
}

const question = () =>
  getNeedsYouLedger()
    ?.snapshot()
    .find(({ holdKey }) => parseHoldKey(holdKey)?.kind === 'plugin-approval')

const approveOnPhone = () =>
  host.call(
    'needsYou.answer',
    { itemId: question()?.id, optionId: 'approve', surface: 'phone' },
    'paired'
  )

const written = (file: string) =>
  vi.waitFor(
    () => expect(existsSync(file) && readFileSync(file, 'utf8')).toBe('from the worker'),
    WAIT
  )

/** Puts the question's deadline right after `at`, wherever the chat saved it. */
function moveDeadline(at: number): void {
  const deadline = String(schedule().at)
  const moved = String(at + 1)
  for (const file of ['schedule.json', 'tool-effects.jsonl'].map(saved).filter(existsSync)) {
    writeFileSync(file, readFileSync(file, 'utf8').replaceAll(deadline, moved))
  }
  const database = new Database(saved('session.sqlite'))
  database.prepare('UPDATE tasks SET record = replace(record, ?, ?)').run(deadline, moved)
  database.close()
}

describe('a write a person is asked about outside the chat', () => {
  it('runs at once when the phone approves it while its worker is parked', async () => {
    const file = await parkWrite()
    await expect(approveOnPhone()).resolves.toMatchObject({ ok: true })
    await written(file)
    await vi.waitFor(() => expect(broker.unconfirmedAnswerSubjects()).toEqual([]), WAIT)
  }, 90_000)

  it('starts its worker again for an answer when that had died', async () => {
    const file = await parkWrite()
    const pid = peekOpenedAgentSessionRecordStore()?.getRecord(SESSION)?.lease.ownerProcess?.pid
    process.kill(pid ?? Number.NaN, 'SIGKILL')
    await expect(approveOnPhone()).resolves.toMatchObject({ ok: true })
    await written(file)
  }, 90_000)

  it('still runs when the host ended before it could tell anybody of the answer', async () => {
    const file = await parkWrite()
    const item = question()
    const key = parseHoldKey(item?.holdKey ?? '')
    const stored =
      key?.kind === 'plugin-approval'
        ? broker.prepareAnswer({ ...key, optionId: 'approve', actor: 'phone' })
        : null
    // The host ends between accepting the answer and telling anybody.
    getNeedsYouLedger()?.claim(
      item?.id ?? '',
      { by: 'you', reason: 'answered', at: Date.now() },
      stored ?? undefined
    )
    await host.quit()
    expect(existsSync(file)).toBe(false)
    bindNeedsYou()
    host.startPlugins()
    await written(file)
    const { items } = await host.journal(SESSION)
    expect(JSON.stringify(items)).toContain('Owner approved this edit via phone.')
    expect(items).not.toContainEqual(
      expect.objectContaining({
        body: expect.objectContaining({
          kind: 'approval',
          resolution: expect.objectContaining({ state: 'pending' })
        })
      })
    )
  }, 90_000)

  it('never runs once the deadline passed unanswered, and the next write is asked about', async () => {
    const file = await parkWrite()
    await host.quit()
    moveDeadline(Date.now())
    bindNeedsYou()
    host.startPlugins()
    await vi.waitFor(() => expect(schedule().state).toBe('idle'), WAIT)
    await host.send(SESSION, 'plan: write:other.txt=more')
    const asked = () => getNeedsYouLedger()?.snapshot() ?? []
    await vi.waitFor(
      () => expect(asked().some((item) => item.originalText.includes('other.txt'))).toBe(true),
      WAIT
    )
    expect(existsSync(file)).toBe(false)
  }, 90_000)
})
