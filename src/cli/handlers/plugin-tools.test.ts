import { afterEach, expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime-client'
import { callTool, connectTools, listTools } from './plugin-tools'

const catalog = {
  skill: { name: 'notes', instructions: 'Write notes.' },
  tools: [
    {
      name: 'append',
      description: 'Add a line',
      inputSchema: { type: 'object', properties: { text: { type: 'string' } } }
    }
  ]
}
function fixture() {
  const client = new RuntimeClient('/temporary-profile')
  const call = vi.spyOn(client, 'call')
  const ctx = {
    client,
    cwd: '/',
    json: true,
    flags: new Map([
      ['key', 'lab.notebook'],
      ['project', 'folder:b'],
      ['tool', 'append'],
      ['input', '{"text":"note"}']
    ])
  }
  const plugin = { pluginKey: 'lab.notebook', generation: 'g1', tools: 'catalog' }
  call.mockImplementation(async (method) => ({
    ok: true as const,
    id: 'test',
    _meta: { runtimeId: 'fixture' },
    result: method === 'plugins.list' ? [plugin] : catalog
  }))
  return { call, ctx }
}

afterEach(() => {
  vi.restoreAllMocks()
})

it('prints the plugin skill and JSON tool schemas and pins calls to the discovered generation', async () => {
  const { ctx, call } = fixture()
  const output = vi.spyOn(console, 'log').mockImplementation(() => {})
  await listTools(ctx)
  expect(output).toHaveBeenCalledWith(JSON.stringify(catalog))
  const bridge = await connectTools(ctx)
  call.mockRejectedValueOnce(new Error('scope_denied'))
  await expect(bridge.call('append', { text: 'note' })).rejects.toThrow('scope_denied')
  expect(call).toHaveBeenLastCalledWith('plugins.tools', {
    pluginKey: 'lab.notebook',
    generation: 'g1',
    request: { method: 'call', name: 'append', input: { text: 'note' }, projectKey: 'folder:b' }
  })
})

it('refuses unlisted tools, invalid input and disabled plugins', async () => {
  const { ctx, call } = fixture()
  const bridge = await connectTools(ctx)
  call.mockClear()
  await expect(bridge.call('runs_recover', {})).rejects.toThrow(
    'Unknown tool runs_recover for lab.notebook. The plugin on this host may be older.'
  )
  expect(call).not.toHaveBeenCalled()
  ctx.flags.set('input', 'bad')
  await expect(callTool(ctx)).rejects.toThrow('JSON object')
  call.mockResolvedValueOnce({ ok: true, id: 'test', _meta: { runtimeId: 'fixture' }, result: [] })
  await expect(listTools(ctx)).rejects.toThrow('No active tool catalog')
})
