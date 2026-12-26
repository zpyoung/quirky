// What a worker is given for one attempt, against the host's own relay, spending record and
// approvals. The provider is a stand-in on loopback.

import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { openStandInProvider } from '../../../config/scripts/pi-durable-prototype/stand-in-provider.mjs'
import { MERCURY_SPEND_HEADERS } from '../mercury/mercury-spend-attribution'
import { holdMercurySpendLedger } from '../mercury/mercury-spend-holder'
import { MERCURY_SPEND_HOLDER_STALE_MS } from '../mercury/mercury-spend-ledger'
import Database from '../sqlite/sync-database'
import { PiDurableModelAccess, piDurableSpendKey } from './durable-model-access'
import { PiDurableModelRequests } from './durable-model-requests'
import type { PiDurableModelCallFact } from './durable-model-requests'

const AGENT = 'plugin:quirky.pi-durable/pi-durable'
const ANSWER_MICROS = 1_000 * 2 + 200 * 10

let directory: string
let access: PiDurableModelAccess
let requests: PiDurableModelRequests
let onRecordFailed: (error: unknown) => void
let provider: Awaited<ReturnType<typeof openStandInProvider>>

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'pi-durable-model-requests-'))
  provider = await openStandInProvider(() => ({ text: 'Done.' }))
  access = new PiDurableModelAccess(directory)
  onRecordFailed = (error) => {
    throw error
  }
  requests = new PiDurableModelRequests({
    access,
    agent: AGENT,
    sessionId: 'session',
    generation: 'one',
    directory,
    onAnswered: () => {},
    onRecordFailed: (error) => onRecordFailed(error)
  })
  requests.notePersonMessage('first')
})

afterEach(async () => {
  await requests.close()
  await provider.close()
  rmSync(directory, { recursive: true, force: true })
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const approve = (more: { dailyLimitMicros?: number; unattended?: boolean } = {}) =>
  access.approve(AGENT, 'Pi Durable', {
    pluginKey: 'quirky.pi-durable',
    provider: 'custom',
    model: 'stand-in-model',
    protocol: 'messages',
    endpoint: provider.url,
    rates: { input: 2, output: 10, cacheRead: 2, cacheWrite: 2 },
    efforts: ['low', 'high'],
    contextWindow: 100_000,
    maxOutputTokens: 4_096,
    ...more
  })

async function ask() {
  const answer = await requests.answer({
    type: 'model-request',
    call: 'call',
    provider: 'custom',
    model: 'stand-in-model',
    effort: 'low',
    kind: 'turn',
    requests: ['first']
  })
  if ('refused' in answer) {
    throw new Error(answer.refused)
  }
  return answer.allowed
}

async function post(
  { url, headers }: Awaited<ReturnType<typeof ask>>,
  changed: Record<string, string> = {},
  effort = 'low'
): Promise<number> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { ...headers, ...changed, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'stand-in-model',
      max_tokens: 100,
      stream: true,
      output_config: { effort },
      messages: [{ role: 'user', content: 'hello' }]
    })
  })
  await response.text()
  return response.status
}

/** Opens the record as a session does, and leaves it as it was. */
async function settledMicros(): Promise<number | undefined> {
  const opened = access.openProvider()
  const [day] = opened.ledger.totals(piDurableSpendKey(AGENT))
  await access.closeProvider(opened)
  return day?.settledMicros
}

it('answers each attempt it gives out once, and none that it did not', async () => {
  approve()
  const first = await ask()
  const second = await ask()
  await expect(post(second)).resolves.toBe(200)
  await expect(post(first)).resolves.toBe(200)
  await expect(post(first)).resolves.toBe(403)
  await expect(
    post(first, {
      [MERCURY_SPEND_HEADERS.attempt]: randomUUID(),
      [MERCURY_SPEND_HEADERS.call]: randomUUID()
    })
  ).resolves.toBe(403)
  expect(provider.requests).toHaveLength(2)
  await expect(settledMicros()).resolves.toBe(2 * ANSWER_MICROS)
})

it('sends an attempt only with the effort and the kind it was asked for', async () => {
  approve()
  await expect(post(await ask(), {}, 'high')).resolves.toBe(403)
  await expect(post(await ask(), { [MERCURY_SPEND_HEADERS.kind]: 'compaction' })).resolves.toBe(403)
  expect(provider.requests).toHaveLength(0)
})

it('lets work nobody waits for call a model billed by use only under a limit', () => {
  const allowsUnattended = (model = 'custom/stand-in-model') =>
    access.allowsUnattended(AGENT, model)
  approve()
  expect(allowsUnattended()).toBe(false)
  approve({ unattended: true })
  expect(allowsUnattended()).toBe(false)
  approve({ dailyLimitMicros: 1_000 })
  expect(allowsUnattended()).toBe(true)
  expect(allowsUnattended('custom/another')).toBe(false)
})

it('approves nothing when the limit it was approved under cannot be saved', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  await settledMicros()
  const record = new Database(join(directory, 'mercury', 'spend', 'spend.db'))
  // As a newer Quirky leaves it: this one may read it and not write it.
  record.pragma('user_version = 99')
  record.close()
  expect(() => approve({ dailyLimitMicros: 1 })).toThrow('was not approved')
  expect(access.approvals.list(AGENT)).toEqual([])
})

it('ends a call whose spending can no longer be read', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  approve()
  const allowed = await ask()
  onRecordFailed = vi.fn<(error: unknown) => void>()
  provider.answer = () => {
    const record = new Database(join(directory, 'mercury', 'spend', 'spend.db'))
    record.exec('ALTER TABLE spend_attempts RENAME TO lost')
    record.close()
    return { text: 'Done.' }
  }
  await expect(post(allowed)).resolves.toBe(200)
  await vi.waitFor(() => expect(onRecordFailed).toHaveBeenCalledOnce())
  const log = readFileSync(join(directory, 'model-requests.jsonl'), 'utf8')
  expect(log).toContain('"end":"answered"')
})

it('keeps its spending and that of Mercury going after the computer slept', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  const mercury = holdMercurySpendLedger(join(directory, 'mercury'))
  approve()
  await expect(post(await ask())).resolves.toBe(200)
  const spender = { profileKey: 'avatar', launchId: 'launch', sessionId: 'avatar-chat' }
  const minted = mercury.ledger.mintGrant({
    ...spender,
    actor: 'avatar',
    role: 'avatar',
    trigger: 'owner',
    submissionId: 'message',
    assignmentId: null,
    parentGrantHash: null,
    capMicros: null,
    model: 'stand-in-model',
    billing: { kind: 'flat' }
  })
  if ('refused' in minted) {
    throw new Error(minted.refused)
  }

  // The clock moves while the computer sleeps, and no timer runs until it wakes.
  vi.setSystemTime(Date.now() + 2 * MERCURY_SPEND_HOLDER_STALE_MS)
  vi.advanceTimersByTime(30_000)

  await expect(post(await ask())).resolves.toBe(200)
  const reserved = mercury.ledger.reserve({
    ...spender,
    grantToken: minted.token,
    admissionId: 'admission',
    callId: 'call',
    attemptId: 'attempt',
    callKind: 'turn',
    parentCallId: null,
    model: 'stand-in-model',
    shape: { requestBytes: 1_000, maxOutputTokens: 1_000, imageBlocks: 0 }
  })
  expect(reserved).toMatchObject({ ok: true })
  mercury.release()
  await expect(post(await ask())).resolves.toBe(200)
})

it('reports a call again when its spending settles late in the ledger', async () => {
  provider.answer = () => ({ status: 500, message: 'boom' })
  const calls: PiDurableModelCallFact[] = []
  const local = new PiDurableModelRequests({
    access,
    agent: AGENT,
    sessionId: 'session',
    generation: 'one',
    directory,
    onAnswered: () => {},
    onRecordFailed: (error) => onRecordFailed(error),
    onModelCall: (fact) => calls.push(fact),
    recheckDelayMs: 10
  })
  try {
    approve()
    local.notePersonMessage('first')
    const answer = await local.answer({
      type: 'model-request',
      call: 'call',
      provider: 'custom',
      model: 'stand-in-model',
      effort: 'low',
      kind: 'turn',
      requests: ['first']
    })
    if ('refused' in answer) {
      throw new Error(answer.refused)
    }
    const attemptId = answer.allowed.headers[MERCURY_SPEND_HEADERS.attempt]
    await expect(post(answer.allowed)).resolves.toBe(500)
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0]?.spent?.state).toBe('uncertain')
    const opened = access.openProvider()
    opened.ledger.settle(attemptId, {
      inputTokens: 1000,
      outputTokens: 200,
      cacheReadTokens: null,
      cacheWriteTokens: null
    })
    await access.closeProvider(opened)
    await vi.waitFor(() => expect(calls).toHaveLength(2))
    expect(calls[1]?.attempt).toBe(calls[0]?.attempt)
    expect(calls[1]?.spent?.state).toBe('settled')
    expect(calls[1]?.spent?.settledMicros).toBe(ANSWER_MICROS)
  } finally {
    await local.close()
  }
})
