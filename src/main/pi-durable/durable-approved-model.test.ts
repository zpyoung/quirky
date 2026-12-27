// Models a person approved for the practice agent, from the approval to what a client is sent. The
// provider is a stand-in on loopback, so nothing here reaches or pays a real one.

import { mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openStandInProvider } from '../../../config/scripts/pi-durable-prototype/stand-in-provider.mjs'
import { setSecretStore } from '../../shared/secret-store'
import { hostTestMessage } from '../native-chat/agent-session-wire/structured-agent-session-host-test-data'
import { testState } from '../persistence-test-harness'
import { peekOpenedAgentSessionRecordStore } from '../runtime/agent-session-record-store-slot'
import Database from '../sqlite/sync-database'
import {
  nextOperationId,
  openDurableChatHost,
  PI_DURABLE_AGENT,
  PI_DURABLE_PLUGIN,
  type DurableChatHost
} from './durable-chat.test-support'
import { piDurableModelAccess, piDurableSpendKey, PRACTICE_MODEL_ID } from './durable-model-access'

vi.mock('electron', () => ({ app: { getPath: () => testState.dir } }))

const SESSION = 'session-approved'
const WAIT = { timeout: 20_000, interval: 25 }
const MODEL = 'custom/stand-in-model'
const KEY = 'canary-key-0123456789abcdef'
const RATES = { input: 2, output: 10, cacheRead: 2, cacheWrite: 2 }
const CHOICE = { model: MODEL, effort: 'high' }
const ANSWER_MICROS = 1_000 * RATES.input + 200 * RATES.output

type Provider = Awaited<ReturnType<typeof openStandInProvider>>
let host: DurableChatHost
let provider: Provider

afterEach(async () => {
  await host.dispose()
  await provider.close()
})

async function openHost(answer: Provider['answer']): Promise<void> {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  // Sealed out of sight, so a key found in a file is one that leaked there.
  setSecretStore({
    isEncryptionAvailable: () => true,
    encryptString: (text) => Buffer.from(Buffer.from(text).toString('hex')),
    decryptString: (cipher) => Buffer.from(cipher.toString(), 'hex').toString(),
    describeProtectionGap: () => null
  })
  provider = await openStandInProvider(answer)
  host = await openDurableChatHost()
  host.startPlugins()
  await host.approve()
  piDurableModelAccess(testState.dir).retryDelayMs = 20
}

const approval = (more: Record<string, unknown> = {}) => ({
  pluginKey: PI_DURABLE_PLUGIN,
  provider: 'custom',
  model: 'stand-in-model',
  endpoint: provider.url,
  protocol: 'messages',
  rates: RATES,
  efforts: ['low', 'high'],
  contextWindow: 100_000,
  maxOutputTokens: 4_096,
  apiKey: KEY,
  ...more
})
const approveModel = (more?: Record<string, unknown>) =>
  host.call('plugins.approveAgentModel', approval(more))

const saysLast = (text: string) =>
  vi.waitFor(async () => {
    const conversation = await host.conversation(SESSION)
    expect(JSON.stringify(conversation.at(-1))).toContain(text)
    expect(host.status(SESSION)).not.toBe('working')
  }, WAIT)

const failure = (text: string) =>
  vi.waitFor(async () => {
    expect(JSON.stringify((await host.journal(SESSION)).items)).toContain(text)
    expect((await host.turns(SESSION)).at(-1)).toMatchObject({ outcome: 'failure' })
  }, WAIT)

const catalog = (as: 'local' | 'paired') =>
  host.call('agentSession.modelCatalog', { agent: PI_DURABLE_AGENT, waitForListing: true }, as)

function savedText(folder: string): string {
  return readdirSync(folder, { recursive: true, encoding: 'utf8' })
    .map((name) => join(folder, name))
    .filter((path) => statSync(path, { throwIfNoEntry: false })?.isFile())
    .map((path) => readFileSync(path, 'latin1'))
    .join('\n')
}

describe('a model approved for the practice agent', () => {
  it('answers a paired caller, is charged once, and shows its key to nobody', async () => {
    await openHost(({ headers }) => ({
      text: headers['x-api-key'] === KEY ? 'Real words.' : 'Wrong key.'
    }))
    await expect(approveModel()).resolves.toMatchObject({ result: { kind: 'saved' } })
    const { worktree } = host.folderWorkspace()
    await expect(
      host.createChat(SESSION, worktree, { as: 'paired', choice: CHOICE, text: 'hello' })
    ).resolves.toMatchObject({ result: { ok: true } })
    await saysLast('Real words.')
    expect(JSON.stringify(await catalog('paired'))).toContain(MODEL)
    expect(await host.conversation(SESSION)).toContainEqual([
      'status',
      expect.stringContaining('answered with stand-in-model')
    ])

    const id = nextOperationId()
    const again = () => host.send(SESSION, 'and again', { as: 'paired', id })
    await again()
    await vi.waitFor(() => expect(provider.requests).toHaveLength(2), WAIT)
    await saysLast('Real words.')
    await expect(again()).resolves.toMatchObject({ result: { ok: true, replayed: true } })
    await host.call('agentSession.close', { sessionId: SESSION })

    provider.answer = ({ headers }) => ({
      status: 401,
      message: `The key ${headers['x-api-key']} was revoked`
    })
    await host.send(SESSION, 'once more', { as: 'paired' })
    await failure('no longer accepts the key')
    expect(provider.requests).toHaveLength(3)
    expect(provider.requests.every(({ headers }) => headers['x-api-key'] === KEY)).toBe(true)

    await host.quit()
    const { spending } = piDurableModelAccess(testState.dir).summary(PI_DURABLE_AGENT, 'Pi Durable')
    expect(spending[0]?.usedMicros).toBe(2 * ANSWER_MICROS)
    expect(host.sentToClients.join('\n')).not.toContain(KEY)
    expect(savedText(testState.dir)).not.toContain(KEY)
  }, 90_000)

  it('lists the approved context window with the model', async () => {
    await openHost(() => ({ text: 'Real words.' }))
    await expect(approveModel()).resolves.toMatchObject({ result: { kind: 'saved' } })
    const options = piDurableModelAccess(testState.dir).options(PI_DURABLE_AGENT)
    expect(options).toContainEqual(
      expect.objectContaining({ id: MODEL, contextWindowTokens: 100_000 })
    )
    expect(options.find(({ id }) => id === PRACTICE_MODEL_ID)).not.toHaveProperty(
      'contextWindowTokens'
    )
  })

  it('lists in-process locality only for the practice model, never for approved endpoints', async () => {
    await openHost(() => ({ text: 'Real words.' }))
    await expect(approveModel()).resolves.toMatchObject({ result: { kind: 'saved' } })
    await expect(
      approveModel({ model: 'remote-model', endpoint: 'https://203.0.113.10/v1' })
    ).resolves.toMatchObject({ result: { kind: 'saved' } })
    await expect(
      approveModel({
        provider: 'openai',
        model: 'key-model',
        endpoint: undefined,
        protocol: 'chat'
      })
    ).resolves.toMatchObject({ result: { kind: 'saved' } })
    const options = piDurableModelAccess(testState.dir).options(PI_DURABLE_AGENT)
    // The stand-in approval rides a loopback endpoint, which proves nothing: a local relay
    // could forward anywhere, so no approved endpoint model claims locality.
    expect(options.find(({ id }) => id === MODEL)).not.toHaveProperty('endpointLocality')
    expect(options.find(({ id }) => id === 'custom/remote-model')).not.toHaveProperty(
      'endpointLocality'
    )
    expect(options.find(({ id }) => id === 'openai/key-model')).not.toHaveProperty(
      'endpointLocality'
    )
    expect(options).toContainEqual(
      expect.objectContaining({ id: PRACTICE_MODEL_ID, endpointLocality: 'local' })
    )
  })

  it('refuses a model this host never approved, and sends nothing in its place', async () => {
    await openHost(() => ({ text: 'Real words.' }))
    await approveModel()
    await host.createChat(SESSION, host.folderWorkspace().worktree, {
      choice: { model: 'custom/on-another-computer' },
      text: 'hello'
    })
    await vi.waitFor(async () => {
      const [submission] = (await host.journal(SESSION)).submissions
      expect(submission?.dispatchState).toBe('rejected')
      expect(JSON.stringify(submission)).toContain('is not approved')
    }, WAIT)
    expect(provider.requests).toHaveLength(0)
    expect(peekOpenedAgentSessionRecordStore()?.getRecord(SESSION)?.options?.model).toBe(
      'custom/on-another-computer'
    )
  }, 90_000)

  it('says that its worker died while the spending record could not be written', async () => {
    await openHost(() => ({ text: 'Real words.' }))
    await approveModel()
    const folder = join(testState.dir, 'mercury', 'spend')
    mkdirSync(folder, { recursive: true })
    const record = new Database(join(folder, 'spend.db'))
    record.pragma('user_version = 99')
    record.close()
    await host.createChat(SESSION, host.folderWorkspace().worktree, {
      as: 'paired',
      choice: CHOICE,
      text: 'hello'
    })
    await failure('spending record is unavailable')
    expect(provider.requests).toHaveLength(0)

    const practice = { key: 'model', value: PRACTICE_MODEL_ID }
    await expect(host.mutate('agentSession.setOption', SESSION, practice)).resolves.toMatchObject({
      result: { ok: true }
    })
    await host.send(SESSION, 'plan: stream')
    await vi.waitFor(async () => {
      expect((await host.conversation(SESSION)).at(-1)?.[1]).toMatch(/^A long answer/)
    }, WAIT)
    const pid = peekOpenedAgentSessionRecordStore()?.getRecord(SESSION)?.lease.ownerProcess?.pid
    expect(pid).toBeDefined()
    process.kill(Number(pid), 'SIGKILL')
    await vi.waitFor(async () => {
      expect(host.status(SESSION)).toBe('idle')
      expect((await host.turns(SESSION)).at(-1)?.state).toBe('interrupted')
    }, WAIT)
  }, 90_000)

  it('does not go on calling the model for a message that a restart cut short', async () => {
    await openHost(() => ({ hang: true }))
    await approveModel()
    await host.createChat(SESSION, host.folderWorkspace().worktree, {
      as: 'paired',
      choice: CHOICE,
      text: 'hello'
    })
    await vi.waitFor(() => expect(provider.requests).toHaveLength(1), WAIT)
    await host.call('agentSession.close', { sessionId: SESSION })
    provider.answer = () => ({ text: 'Real words.' })
    await host.send(SESSION, 'from a script')
    await failure('No person asked for this')
    expect(provider.requests).toHaveLength(1)

    await host.send(SESSION, 'from a person', { as: 'paired' })
    await saysLast('Real words.')
    expect(provider.requests.map(({ prompt }) => prompt)).toEqual(['hello', 'from a person'])
    const spent = piDurableModelAccess(testState.dir).openProvider()
    const [day] = spent.ledger.totals(piDurableSpendKey(PI_DURABLE_AGENT))
    await piDurableModelAccess(testState.dir).closeProvider(spent)
    expect(day.settledMicros).toBe(ANSWER_MICROS)
  }, 90_000)

  it('answers a queued message for whoever queued it', async () => {
    await openHost(() => ({ text: 'Real words.' }))
    await approveModel()
    await host.createChat(SESSION, host.folderWorkspace().worktree, { text: 'plan: stream' })
    const choose = (model: string) =>
      host.mutate('agentSession.setOption', SESSION, { key: 'model', value: model })
    const queue = async (text: string, as?: 'paired') => {
      await vi.waitFor(() => expect(host.status(SESSION)).toBe('working'), WAIT)
      await choose(MODEL)
      await expect(
        host.mutate(
          'agentSession.send',
          SESSION,
          { body: hostTestMessage(text), delivery: 'queue-if-active' },
          { as }
        )
      ).resolves.toMatchObject({ result: { ok: true, value: { queued: { state: 'waiting' } } } })
    }
    await queue('from a person', 'paired')
    await saysLast('Real words.')
    expect(provider.requests.map(({ prompt }) => prompt)).toEqual(['from a person'])

    await choose(PRACTICE_MODEL_ID)
    await host.send(SESSION, 'plan: stream', { as: 'paired' })
    await queue('from a script')
    await failure('No person asked for this')
    expect(provider.requests).toHaveLength(1)
  }, 90_000)
})
