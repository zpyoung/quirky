import { expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime-client'
import { PLUGIN_HANDLERS } from './plugin'

async function unlink(flags: [string, string | boolean][]) {
  const client = new RuntimeClient('/temporary-profile')
  const call = vi.spyOn(client, 'call').mockImplementation(async (name) => ({
    ok: true as const,
    id: 'test',
    _meta: { runtimeId: 'fixture' },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each stubbed method returns the shape its caller reads.
    result: (name === 'plugins.list'
      ? [{ pluginKey: 'lab.pibolt', generation: 'g1', status: 'idle' }]
      : { pluginKey: 'lab.pibolt' }) as never
  }))
  vi.spyOn(console, 'log').mockImplementation(() => {})
  await PLUGIN_HANDLERS['plugin unlink']({
    flags: new Map([['key', 'lab.pibolt'], ...flags]),
    client,
    cwd: '/work',
    json: false
  })
  vi.restoreAllMocks()
  return call.mock.calls.at(-1)
}

it('asks the host to stop running turns only when told to', async () => {
  const request = { action: 'unlink', pluginKey: 'lab.pibolt', expectedGeneration: 'g1' }

  await expect(unlink([])).resolves.toEqual(['plugins.manage', request])
  await expect(unlink([['stop-running', true]])).resolves.toEqual([
    'plugins.manage',
    { ...request, stopRunning: true }
  ])
})
