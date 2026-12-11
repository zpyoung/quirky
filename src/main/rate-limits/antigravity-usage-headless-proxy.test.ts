import { once } from 'node:events'
import { createServer, get, type RequestListener } from 'node:http'
import { beforeEach, expect, it, vi, type TestContext } from 'vitest'
import { ANTIGRAVITY_USAGE_ARGS, ANTIGRAVITY_VERSION_ARGS } from './antigravity-usage-command'
import {
  fetchAntigravityRateLimits,
  resetAntigravityUsageSupportForTests,
  type FetchAntigravityRateLimitsOptions
} from './antigravity-usage-fetcher'

type RunCommand = NonNullable<FetchAntigravityRateLimitsOptions['runCommand']>

beforeEach(resetAntigravityUsageSupportForTests)

function headless(options: FetchAntigravityRateLimitsOptions) {
  return fetchAntigravityRateLimits({
    platform: 'darwin',
    resolveCommand: async () => '/fixture/agy',
    resolveEnvironment: async () => ({}),
    checkCredentialPresence: async () => 'present',
    ...options
  })
}

function childResult(stdout: string, code = 0) {
  return { code, signal: null, stdout, stderr: '', timedOut: false }
}

it.each([
  { name: 'no route', env: {} },
  { name: 'an inherited HTTPS proxy', env: { HTTPS_PROXY: 'http://127.0.0.1:3128' } },
  { name: 'an inherited bypass', env: { NO_PROXY: '*' } },
  {
    name: 'an invalid Settings proxy and an inherited HTTPS proxy',
    env: { HTTPS_PROXY: 'http://127.0.0.1:3128' },
    networkProxySettings: { httpProxyUrl: 'ftp://127.0.0.1:3128' }
  }
])('refuses headless quota and OAuth traffic with $name', async ({ env, networkProxySettings }) => {
  const runCommand = vi.fn<RunCommand>(async () => childResult('agy version 1.2.11'))
  const result = await headless({
    force: true,
    networkProxySettings,
    resolveEnvironment: async () => env,
    runCommand
  })

  expect(result).toMatchObject({ status: 'unavailable', usageMetadata: { failureKind: 'network' } })
  expect(runCommand.mock.calls.map(([spec]) => spec.args)).toEqual([ANTIGRAVITY_VERSION_ARGS])
})

async function serve(onTestFinished: TestContext['onTestFinished'], handler: RequestListener) {
  const server = createServer(handler).listen(0, '127.0.0.1')
  await once(server, 'listening')
  onTestFinished(async () => {
    const closed = once(server, 'close')
    server.close()
    await closed
  })
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Expected a loopback listener')
  }
  return `http://127.0.0.1:${address.port}`
}

it('sends the exact fixture request to the configured proxy once and never retries direct', async ({
  onTestFinished
}) => {
  const originRequests: (string | undefined)[] = []
  const proxyRequests: (string | undefined)[] = []
  const origin = await serve(onTestFinished, (request, response) => {
    originRequests.push(request.url)
    response.writeHead(200).end()
  })
  const proxy = await serve(onTestFinished, (request, response) => {
    proxyRequests.push(request.url)
    response.writeHead(502).end()
  })
  const target = `${origin}/fixture/usage?read=1`
  const runCommand = vi.fn<RunCommand>(async ({ args, env }) => {
    if (args?.[0] === '--version') {
      return childResult('agy version 1.2.11')
    }
    // This is a loopback-only child fixture, not a model of agy's transport.
    const route = env?.HTTPS_PROXY
    const destination = new URL(route || target)
    expect(destination.hostname).toBe('127.0.0.1')
    const { promise, resolve, reject } = Promise.withResolvers<number | undefined>()
    get(
      destination,
      {
        agent: false,
        signal: AbortSignal.timeout(2_000),
        ...(route ? { path: target } : {})
      },
      (response) => {
        response.resume()
        response.once('end', () => resolve(response.statusCode))
      }
    ).once('error', reject)
    const code = await promise
    return childResult('', code === 200 ? 0 : 1)
  })

  const result = await headless({
    networkProxySettings: { httpProxyUrl: proxy },
    runCommand
  })
  expect(result.status).toBe('error')
  expect(proxyRequests).toEqual([target])
  expect(originRequests).toEqual([])
  expect(runCommand.mock.calls.map(([spec]) => spec.args)).toEqual([
    ANTIGRAVITY_VERSION_ARGS,
    ANTIGRAVITY_USAGE_ARGS
  ])
})
