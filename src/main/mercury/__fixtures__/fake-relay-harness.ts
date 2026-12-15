// A loopback stand-in for Anthropic and a client for the relay's routes, shared by relay tests.
// Nothing here reaches a real provider or holds a real key.

import { randomUUID } from 'node:crypto'
import {
  createServer,
  request,
  type IncomingMessage,
  type Server,
  type ServerResponse
} from 'node:http'
import { afterEach } from 'vitest'
import type { MercuryProviderFault } from '../../../shared/mercury-profiles'
import { MercuryMessagesRelay, type MercuryRouteGrant } from '../mercury-messages-relay'
import { LedgerSpendGate } from '../mercury-spend-gate'
import { MercurySpendLedger } from '../mercury-spend-ledger'

export type Seen = {
  method: string | undefined
  url: string | undefined
  headers: IncomingMessage['headers']
  body: string
  closed: Promise<void>
}

export type Upstream = {
  server: Server
  url: URL
  seen: Seen[]
  answer: (seen: Seen, response: ServerResponse) => void
}

export const REF_A = 'a'.repeat(32)
export const REF_B = 'b'.repeat(32)
export const KEYS: Record<string, string> = {
  [REF_A]: 'sk-ant-profile-a-0000000000000000',
  [REF_B]: 'sk-ant-profile-b-1111111111111111'
}

const open: { close(): Promise<void> }[] = []
afterEach(async () => {
  await Promise.all(open.splice(0).map((item) => item.close()))
})

export async function fakeUpstream(answer: Upstream['answer']): Promise<Upstream> {
  const seen: Seen[] = []
  const upstream: Upstream = { server: createServer(), url: new URL('http://x'), seen, answer }
  upstream.server.on('request', (incoming, response) => {
    const chunks: Buffer[] = []
    let closed!: () => void
    const entry: Seen = {
      method: incoming.method,
      url: incoming.url,
      headers: incoming.headers,
      body: '',
      closed: new Promise((resolve) => (closed = resolve))
    }
    response.once('close', () => closed())
    incoming.on('data', (chunk: Buffer) => chunks.push(chunk))
    incoming.on('end', () => {
      entry.body = Buffer.concat(chunks).toString('utf8')
      seen.push(entry)
      upstream.answer(entry, response)
    })
  })
  await new Promise<void>((resolve) => upstream.server.listen(0, '127.0.0.1', resolve))
  const address = upstream.server.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0
  upstream.url = new URL(`http://127.0.0.1:${port}/v1/messages`)
  open.push({
    close: () =>
      new Promise((resolve) => {
        upstream.server.closeAllConnections()
        upstream.server.close(() => resolve())
      })
  })
  return upstream
}

export function newGate(
  ledger = new MercurySpendLedger({ directory: ':memory:', now: () => 1_000 })
): LedgerSpendGate & { ledger: MercurySpendLedger } {
  ledger.heartbeat()
  return Object.assign(new LedgerSpendGate(ledger), { ledger })
}

/** Everything the record still counts as reserved or uncertain, in micro-dollars. */
export function heldMicros(gate: { ledger: MercurySpendLedger }): number {
  const [day] = gate.ledger.totals('profile-a')
  return day.projectedMicros - day.settledMicros
}

export function relayFor(upstream: Upstream, spend = newGate()) {
  const faults: { profileKey: string; fault: MercuryProviderFault | null }[] = []
  const relay = new MercuryMessagesRelay({
    openCredential: (ref) => KEYS[ref] ?? null,
    spend,
    onProviderFault: (profileKey, fault) => faults.push({ profileKey, fault }),
    // as the host does: a revoked route ends every grant minted for its launch
    onRouteRevoked: (launchId) => spend.ledger.closeLaunch(launchId),
    upstream: { url: upstream.url },
    now: () => 1_000
  })
  open.push(relay)
  return { relay, spend, faults }
}

export function grant(
  profileKey: string,
  credentialRef: string,
  model = 'claude-sonnet-5-5'
): MercuryRouteGrant {
  return { profileKey, credentialRef, admit: () => ({ model }) }
}

/** One turn's grant on `route`, as a metering owner holds it: each call made with the returned
 *  headers is a fresh attempt of a fresh call under that grant. */
export function attributedTurn(
  spend: { ledger: MercurySpendLedger },
  route: { launchId: string },
  profileKey = 'profile-a'
): () => Record<string, string> {
  const minted = spend.ledger.mintGrant({
    profileKey,
    launchId: route.launchId,
    actor: 'avatar',
    role: 'avatar',
    trigger: 'owner',
    sessionId: 'sess_01',
    submissionId: randomUUID(),
    assignmentId: null,
    parentGrantHash: null,
    capMicros: null,
    model: 'claude-sonnet-5-5'
  })
  if ('refused' in minted) {
    throw new Error(minted.refused)
  }
  return () => ({
    'x-quirky-spend-grant': minted.token,
    'x-quirky-session': 'sess_01',
    'x-quirky-admission': 'adm_01',
    'x-quirky-call-id': randomUUID(),
    'x-quirky-attempt-id': randomUUID(),
    'x-quirky-call-kind': 'turn'
  })
}

export type Reply = { status: number; headers: IncomingMessage['headers']; body: string }

export function post(
  url: string,
  token: string,
  body: unknown,
  options: {
    method?: string
    auth?: 'x-api-key' | 'bearer' | 'none'
    headers?: Record<string, string>
    onResponse?: (incoming: IncomingMessage) => void
  } = {}
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const text = typeof body === 'string' ? body : JSON.stringify(body)
    const authHeader: Record<string, string> =
      options.auth === 'bearer'
        ? { authorization: `Bearer ${token}` }
        : options.auth === 'none'
          ? {}
          : { 'x-api-key': token }
    const outgoing = request(
      url,
      {
        method: options.method ?? 'POST',
        headers: { 'content-type': 'application/json', ...authHeader, ...options.headers }
      },
      (incoming) => {
        options.onResponse?.(incoming)
        const chunks: Buffer[] = []
        incoming.on('data', (chunk: Buffer) => chunks.push(chunk))
        incoming.on('end', () =>
          resolve({
            status: incoming.statusCode ?? 0,
            headers: incoming.headers,
            body: Buffer.concat(chunks).toString('utf8')
          })
        )
        incoming.on('error', reject)
      }
    )
    outgoing.on('error', reject)
    outgoing.end(text)
  })
}

export const messages = (model = 'claude-sonnet-5-5') => ({
  model,
  system: 'be brief',
  messages: [{ role: 'user', content: 'hello' }],
  max_tokens: 1024,
  stream: true
})

export const sse = [
  'event: message_start',
  'data: {"type":"message_start","message":{"usage":{"input_tokens":12,"output_tokens":1}}}',
  '',
  'event: content_block_delta',
  'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"hi"}}',
  '',
  'event: message_delta',
  'data: {"type":"message_delta","usage":{"output_tokens":7}}',
  '',
  ''
].join('\n')

export const chatRequest = (model = 'claude-sonnet-5-5', stream = true) => ({
  model,
  messages: [{ role: 'user', content: 'hello' }],
  stream
})

export const responsesRequest = (model = 'claude-sonnet-5-5', stream = true) => ({
  model,
  instructions: 'be brief',
  input: [{ role: 'user', content: [{ type: 'input_text', text: 'hello' }] }],
  store: false,
  stream
})

export const chatSse = [
  'data: {"id":"chatcmpl-1","choices":[{"delta":{"content":"hi"}}],"usage":null}',
  '',
  'data: {"id":"chatcmpl-1","choices":[],"usage":{"prompt_tokens":100,"completion_tokens":10,"prompt_tokens_details":{"cached_tokens":40}}}',
  '',
  'data: [DONE]',
  '',
  ''
].join('\n')

export const responsesSse = [
  'event: response.created',
  'data: {"type":"response.created","response":{"id":"resp_1","status":"in_progress","usage":null}}',
  '',
  'event: response.output_text.delta',
  'data: {"type":"response.output_text.delta","delta":"hi"}',
  '',
  'event: response.completed',
  'data: {"type":"response.completed","response":{"id":"resp_1","status":"completed","usage":{"input_tokens":100,"input_tokens_details":{"cached_tokens":40},"output_tokens":10}}}',
  '',
  ''
].join('\n')
