import { afterEach, expect, it, vi } from 'vitest'
import type { HandlerContext } from '../dispatch'
import { RuntimeClientError } from '../runtime-client'
import { TRAJECTORY_STORE_HANDLERS } from './trajectory-store'

afterEach(() => vi.restoreAllMocks())

async function run(command: string, answer: (method: string) => unknown, flags = {}) {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const call = vi.fn(async (method: string, _params?: unknown) => ({ result: answer(method) }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these handlers read only client.call, flags and json.
  const context = {
    client: { call },
    flags: new Map(Object.entries(flags)),
    json: false
  } as unknown as HandlerContext
  await TRAJECTORY_STORE_HANDLERS[command](context)
  return { call, text: log.mock.calls.join('\n') }
}

const olderHost = (method: string) => {
  if (method.startsWith('trajectoryStore.')) {
    throw new RuntimeClientError('method_not_found', method)
  }
  return {}
}

it('shows a host without the methods as unavailable', async () => {
  const { text } = await run('trajectory-store status', olderHost)

  expect(text).toContain('Trajectory store: unavailable')
  expect(text).toContain('Update it there')
})

it('fails to enable the store on a host without the methods', async () => {
  await expect(run('trajectory-store enable', olderHost, { memory: true })).rejects.toMatchObject({
    code: 'incompatible_runtime'
  })
})

it('reads a newer host without trusting states and capabilities it does not know', async () => {
  const { text } = await run('trajectory-store check', () => ({
    state: 'hibernating',
    reason: 'moon_phase',
    engine: 'trajectdb',
    version: '9.0.0',
    capabilities: ['time-travel', 'scoped-read'],
    added: true
  }))

  expect(text).toContain('Trajectory store: unavailable (trajectdb 9.0.0)')
  expect(text).toContain('Tested: scoped-read')
  expect(text).not.toContain('time-travel')
})

it.each([{}, { memory: true, port: '27318' }, { program: '/opt/trajectdb' }])(
  'refuses an unclear choice of store: %o',
  async (flags) => {
    await expect(run('trajectory-store enable', () => ({}), flags)).rejects.toMatchObject({
      code: 'invalid_argument'
    })
  }
)
