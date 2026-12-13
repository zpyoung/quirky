import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  attributedTurn,
  fakeUpstream,
  grant,
  messages,
  newGate,
  post,
  REF_A,
  REF_B,
  sse
} from './__fixtures__/fake-relay-harness'
import {
  MERCURY_JOURNEY_FIXTURE_KEY,
  MERCURY_JOURNEY_PORT_ENV,
  mercuryJourneyEndpoint,
  mercuryJourneyProvider,
  mercuryJourneyProviderFor
} from './mercury-journey-provider'
import { ANTHROPIC_MESSAGES_ENDPOINT, MercuryMessagesRelay } from './mercury-messages-relay'

const stored: Record<string, string> = {
  [REF_A]: MERCURY_JOURNEY_FIXTURE_KEY,
  // a profile holding anything but the fixture, as a real key would be
  [REF_B]: 'sk-ant-api03-not-the-fixture-0000000000'
}

const cleanup: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const step of cleanup.splice(0).toReversed()) {
    await step()
  }
})

function temporaryProfile(): string {
  const dir = mkdtempSync(join(tmpdir(), 'quirky-journey-provider-'))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function journeyRelay(env: NodeJS.ProcessEnv, dataDirectory: string) {
  const journey = mercuryJourneyProviderFor(env, dataDirectory)
  const spend = newGate()
  const relay = new MercuryMessagesRelay({
    openCredential: journey.openCredential((ref) => stored[ref] ?? null),
    spend,
    onProviderFault: () => {},
    upstream: journey.upstream,
    now: () => 1_000
  })
  cleanup.push(() => relay.close())
  return { relay, spend, journey }
}

describe('the journey Messages provider', () => {
  it('is absent from a build without the switch, whatever the environment says', () => {
    const previous = process.env[MERCURY_JOURNEY_PORT_ENV]
    process.env[MERCURY_JOURNEY_PORT_ENV] = '4000'
    cleanup.push(() => {
      if (previous === undefined) {
        delete process.env[MERCURY_JOURNEY_PORT_ENV]
      } else {
        process.env[MERCURY_JOURNEY_PORT_ENV] = previous
      }
    })
    expect(mercuryJourneyProvider(temporaryProfile())).toBeNull()
    expect(ANTHROPIC_MESSAGES_ENDPOINT.href).toBe('https://api.anthropic.com/v1/messages')
  })

  it('takes only a bare decimal loopback port and builds the fixed path itself', () => {
    expect(mercuryJourneyEndpoint('4000')?.href).toBe('http://127.0.0.1:4000/v1/messages')
    expect(mercuryJourneyEndpoint('65535')?.href).toBe('http://127.0.0.1:65535/v1/messages')
    for (const raw of [
      undefined,
      '',
      '0',
      '04000',
      '65536',
      '+4000',
      ' 4000',
      '4000 ',
      '0x50',
      '4e3',
      '127.0.0.1:4000',
      'http://127.0.0.1:4000',
      'localhost',
      '4000/v1/other'
    ]) {
      expect(mercuryJourneyEndpoint(raw), String(raw)).toBeNull()
    }
  })

  it('forwards a turn with the fixture key to the loopback port only', async () => {
    const upstream = await fakeUpstream((_seen, response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.end(sse)
    })
    const { relay, spend } = journeyRelay(
      { [MERCURY_JOURNEY_PORT_ENV]: upstream.url.port },
      temporaryProfile()
    )
    const route = await relay.issue(grant('profile-a', REF_A))

    const reply = await post(route.baseUrl, route.token, messages(), {
      headers: attributedTurn(spend, route)()
    })

    expect(reply.status).toBe(200)
    expect(upstream.seen).toHaveLength(1)
    expect(upstream.seen[0]?.headers['x-api-key']).toBe(MERCURY_JOURNEY_FIXTURE_KEY)
  })

  it('never sends a key that is not the fixture', async () => {
    const upstream = await fakeUpstream((_seen, response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.end(sse)
    })
    const { relay, spend } = journeyRelay(
      { [MERCURY_JOURNEY_PORT_ENV]: upstream.url.port },
      temporaryProfile()
    )
    const route = await relay.issue(grant('profile-a', REF_B))

    const reply = await post(route.baseUrl, route.token, messages(), {
      headers: attributedTurn(spend, route)()
    })

    expect(reply.status).not.toBe(200)
    expect(upstream.seen).toHaveLength(0)
    expect(JSON.stringify(reply)).not.toContain(stored[REF_B])
  })

  const refusals: { name: string; env: NodeJS.ProcessEnv | null; inTemporary: boolean }[] = [
    { name: 'no port', env: {}, inTemporary: true },
    {
      name: 'a malformed port',
      env: { [MERCURY_JOURNEY_PORT_ENV]: '127.0.0.1:4000' },
      inTemporary: true
    },
    { name: 'a profile outside the temporary folder', env: null, inTemporary: false }
  ]
  it.each(refusals)('refuses every call with $name, and reaches nothing', async (refusal) => {
    const upstream = await fakeUpstream((_seen, response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.end(sse)
    })
    const dataDirectory = refusal.inTemporary
      ? temporaryProfile()
      : join(parse(tmpdir()).root, 'quirky-journey-outside-temporary')
    const { relay, spend } = journeyRelay(
      refusal.env ?? { [MERCURY_JOURNEY_PORT_ENV]: upstream.url.port },
      dataDirectory
    )
    const route = await relay.issue(grant('profile-a', REF_A))

    const reply = await post(route.baseUrl, route.token, messages(), {
      headers: attributedTurn(spend, route)()
    })

    expect(reply.status).toBe(502)
    expect(upstream.seen).toHaveLength(0)
  })
})
