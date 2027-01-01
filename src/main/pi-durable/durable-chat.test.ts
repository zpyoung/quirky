// The practice agent's chat on the real host, from the plugin's files to its worker process.

import { execFileSync } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  readReceipts,
  startWorker
} from '../../../config/scripts/pi-durable-prototype/worker-process.mjs'
import { testState } from '../persistence-test-harness'
import { peekOpenedAgentSessionRecordStore } from '../runtime/agent-session-record-store-slot'
import {
  nextOperationId,
  openDurableChatHost,
  type CallerName,
  type DurableChatHost
} from './durable-chat.test-support'
import { PiDurableToolReceipts } from './durable-tool-receipts'

vi.mock('electron', () => ({ app: { getPath: () => testState.dir } }))

const SESSION = 'session-durable'
const WAIT = { timeout: 20_000, interval: 25 }
const EDITS = 30
const MANY_EDITS = `plan: ${Array.from({ length: EDITS }, (_, index) => `edit:${index}`).join(' | ')}`
const ACCEPTED = { ok: true, result: { ok: true } }

let host: DurableChatHost

afterEach(() => host.dispose())

async function openApprovedHost(): Promise<DurableChatHost> {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  host = await openDurableChatHost()
  host.startPlugins()
  await host.approve()
  return host
}

const answered = (text: string, sessionId = SESSION) =>
  vi.waitFor(async () => {
    const last = (await host.conversation(sessionId)).at(-1)
    expect(last?.[0]).toBe('assistant')
    expect(last?.[1]).toContain(text)
    expect(host.status(sessionId)).toBe('idle')
  }, WAIT)

const streaming = () =>
  vi.waitFor(async () => {
    expect((await host.conversation(SESSION)).at(-1)?.[1]).toMatch(/^A long answer/)
  }, WAIT)

const workerPid = () => {
  const pid = peekOpenedAgentSessionRecordStore()?.getRecord(SESSION)?.lease.ownerProcess?.pid
  if (!pid) {
    throw new Error('no worker owns the chat')
  }
  return pid
}

const card = async () => {
  const cards = (await host.journal(SESSION)).items.filter(({ body }) => body.kind === 'approval')
  return cards.at(-1)
}

const edits = async () =>
  (await host.journal(SESSION)).items.flatMap(({ body }) =>
    body.kind === 'tool-call' ? [body.state] : []
  )

describe('a Pi Durable chat', () => {
  it.each<[CallerName, 'folderWorkspace' | 'gitWorktree']>([
    ['local', 'folderWorkspace'],
    ['paired', 'gitWorktree']
  ])(
    'opens, sends, steers, stops, closes and reopens for a %s caller in a %s',
    async (as, workspace) => {
      await openApprovedHost()
      const { worktree } = host[workspace]()
      await expect(
        host.createChat(SESSION, worktree, { as, text: 'the same words' })
      ).resolves.toMatchObject(ACCEPTED)
      await answered('Finished after 1 user messages')

      const retried = nextOperationId()
      const again = () => host.send(SESSION, 'the same words', { as, id: retried })
      await expect(again()).resolves.toMatchObject(ACCEPTED)
      await answered('Finished after 2 user messages')
      await expect(again()).resolves.toMatchObject({ result: { ok: true, replayed: true } })
      await expect(
        host.send(SESSION, 'different words', { as, id: retried })
      ).resolves.toMatchObject({
        result: { ok: false, refusal: { code: 'agent_session_operation_conflict' } }
      })

      await host.send(SESSION, MANY_EDITS, { as })
      await vi.waitFor(async () => expect(await edits()).toContain('completed'), WAIT)
      await host.send(SESSION, 'steered in', { as })
      await answered('Finished after 4 user messages')
      expect(await edits()).toEqual(Array(EDITS).fill('completed'))
      // A message that waited for the edits to end would have had a turn of its own.
      expect((await host.turns(SESSION)).map(({ state }) => state)).toEqual(
        Array(3).fill('completed')
      )

      await host.send(SESSION, 'plan: stream', { as })
      await streaming()
      const running = (await host.turns(SESSION)).at(-1)
      await expect(
        host.mutate('agentSession.cancel', SESSION, { turnId: running?.turnId }, { as })
      ).resolves.toMatchObject({ result: { ok: true, value: { cancelled: true } } })
      await vi.waitFor(async () => {
        expect((await host.turns(SESSION)).at(-1)).toMatchObject({
          turnId: running?.turnId,
          state: 'interrupted',
          outcome: 'cancellation'
        })
      }, WAIT)

      const before = await host.conversation(SESSION)
      await host.call('agentSession.close', { sessionId: SESSION }, as)
      await host.send(SESSION, 'plan:', { as })
      await answered('Finished after')

      const after = await host.conversation(SESSION)
      expect(after.slice(0, before.length)).toEqual(before)
      expect(after.filter(([who]) => who === 'user').map(([, text]) => text)).toEqual([
        'the same words',
        'the same words',
        MANY_EDITS,
        'steered in',
        'plan: stream',
        'plan:'
      ])
      await host.call('agentSession.close', { sessionId: SESSION }, as)
      const { submissions } = await host.journal(SESSION)
      const saved: { requestId: string }[] = await readReceipts(host.conversationFolder(SESSION))
      expect(saved.map(({ requestId }) => requestId)).toEqual(
        submissions.map(({ clientMessageId }) => clientMessageId)
      )
    },
    90_000
  )

  it('goes on with an answer its killed worker had started', async () => {
    await openApprovedHost()
    await host.createChat(SESSION, host.folderWorkspace().worktree, { text: 'plan: stream' })
    await streaming()
    process.kill(workerPid(), 'SIGKILL')
    await vi.waitFor(() => expect(host.status(SESSION)).toBe('idle'), WAIT)

    await host.send(SESSION, 'plan:')
    await answered('Finished after 2 user messages')
    expect((await host.turns(SESSION)).map(({ state }) => state)).toEqual([
      'interrupted',
      'completed',
      'completed'
    ])
    const chat = await host.conversation(SESSION)
    expect(chat.filter(([, text]) => text === 'plan: stream')).toHaveLength(1)
    // The words it had written when it was killed are not left beside the whole answer.
    expect(chat.filter(([, text]) => text.startsWith('A long answer'))).toHaveLength(1)
    expect(chat).toContainEqual(['status', expect.stringContaining('The whole answer follows')])
  }, 90_000)

  it('opens again while it waits for its checks', async () => {
    await openApprovedHost()
    const { worktree } = host.folderWorkspace()
    await host.createChat(SESSION, worktree, { text: 'hello' })
    await answered('after 1 user')
    const folder = host.conversationFolder(SESSION)
    await host.call('agentSession.close', { sessionId: SESSION })
    new PiDurableToolReceipts(folder).recordVerificationWait('request', 'revision')

    expect(await host.send(SESSION, 'are you back')).toMatchObject(ACCEPTED)
    await answered('after 2 user')
  }, 90_000)

  it('ends an answer that was stopped while its worker could not hear it', async () => {
    await openApprovedHost()
    await host.createChat(SESSION, host.folderWorkspace().worktree, { text: 'plan: stream' })
    await streaming()
    // The process that owns the chat only relays, and the worker is its one child.
    const worker = execFileSync('pgrep', ['-P', String(workerPid())], { encoding: 'utf8' })
    process.kill(Number(worker), 'SIGSTOP')
    const [stopped] = await host.turns(SESSION)
    await expect(
      host.mutate('agentSession.cancel', SESSION, { turnId: stopped?.turnId })
    ).resolves.toMatchObject({ result: { ok: true, value: { cancelled: true } } })

    await host.send(SESSION, 'plan:')
    await answered('Finished after 2 user messages')
    expect((await host.turns(SESSION)).map(({ outcome }) => outcome)).toEqual([
      'cancellation',
      'success'
    ])
  }, 90_000)

  it.each([
    { wasSaved: false, state: 'rejected', userMessages: 2 },
    { wasSaved: true, state: 'accepted', userMessages: 3 }
  ])(
    'shows a send its worker died on as unknown, then as $state once it can tell',
    async ({ wasSaved, state, userMessages }) => {
      await openApprovedHost()
      await host.createChat(SESSION, host.folderWorkspace().worktree, { text: 'one' })
      await answered('Finished after 1 user messages')
      const pid = workerPid()
      process.kill(pid, 'SIGSTOP')
      const id = nextOperationId()
      await host.send(SESSION, 'in between', { id })
      const submission = async () =>
        (await host.journal(SESSION)).submissions.find(
          ({ clientMessageId }) => clientMessageId === id
        )
      await vi.waitFor(async () => expect((await submission())?.handedOverAt).toBeDefined(), WAIT)
      process.kill(pid, 'SIGKILL')
      await vi.waitFor(async () => {
        expect(await submission()).toMatchObject({ dispatchState: 'unknown' })
      }, WAIT)
      if (wasSaved) {
        const worker = startWorker(host.conversationFolder(SESSION), { guarded: true })
        await worker.started()
        await worker.request('submit', { requestId: id, text: 'in between', whenBusy: 'followUp' })
        await worker.kill()
      }

      await host.send(SESSION, 'afterwards')
      await answered(`Finished after ${userMessages} user messages`)
      expect(await submission()).toMatchObject({ dispatchState: state })
    },
    90_000
  )

  it('asks a person about an edit nobody can prove, and holds later edits for the answer', async () => {
    await openApprovedHost()
    await host.createChat(SESSION, host.folderWorkspace().worktree, { text: 'one' })
    await answered('Finished after 1 user messages')
    await host.call('agentSession.close', { sessionId: SESSION })
    const worker = startWorker(host.conversationFolder(SESSION), {
      guarded: true,
      hold: { point: 'edit:after-effect' }
    })
    await worker.started()
    await worker.request('resume')
    worker
      .request('submit', { requestId: 'cut-short', text: 'plan: edit:first', whenBusy: 'followUp' })
      .catch(() => {})
    await worker.held('edit:after-effect')
    await worker.kill()

    await host.send(SESSION, 'plan: edit:second')
    await vi.waitFor(async () => {
      expect((await card())?.body).toMatchObject({
        title: 'Was this edit applied?',
        resolution: { state: 'pending' }
      })
      expect(host.status(SESSION)).toBe('attention')
    }, WAIT)
    expect(await edits()).not.toContain('completed')
    const asked = await card()
    if (!asked) {
      throw new Error('the card is gone')
    }
    await expect(host.answer(SESSION, asked, 'applied')).resolves.toMatchObject(ACCEPTED)
    await vi.waitFor(() => expect(host.status(SESSION)).toBe('idle'), WAIT)
    await host.send(SESSION, 'plan: edit:third')
    await answered('Finished after 4 user messages')
    expect((await edits()).at(-1)).toBe('completed')
    expect((await card())?.body).toMatchObject({
      resolution: { state: 'resolved', selectedOptionId: 'applied' }
    })
  }, 90_000)

  it('starts a new saved session for a rewind and for a fork, and says so', async () => {
    await openApprovedHost()
    await host.createChat(SESSION, host.folderWorkspace().worktree, { text: 'one' })
    await answered('Finished after 1 user messages')
    await host.send(SESSION, 'two')
    await answered('Finished after 2 user messages')
    const first = host.conversationFolder(SESSION)
    const { items, cursor } = await host.journal(SESSION)
    const target = items.findLast(({ body }) => body.kind === 'message' && body.role === 'user')
    await expect(
      host.mutate('agentSession.rewind', SESSION, {
        itemId: target?.itemId,
        expectedEpoch: cursor.epoch
      })
    ).resolves.toMatchObject(ACCEPTED)
    await host.send(SESSION, 'another way')
    await answered('Finished after 1 user messages')
    expect(host.conversationFolder(SESSION)).not.toBe(first)
    const notice = expect.stringContaining('cannot copy or rewind a saved session')
    expect((await host.conversation(SESSION)).at(-3)).toEqual(['status', notice])

    const fork = await host.forkChat(SESSION)
    await host.send(fork, 'in the copy')
    await answered('Finished after 1 user messages', fork)
    expect((await host.conversation(fork)).at(-3)).toEqual(['status', notice])
  }, 90_000)
})
