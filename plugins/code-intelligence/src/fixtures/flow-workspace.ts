/** The same capability on every surface: a window, the preload bridge, main, the runtime and a phone. */
export const APP_WORKSPACE = {
  'src/preload/index.ts': `import { contextBridge } from 'electron'
import { pluginsApi } from './plugins-bridge'

const api = { plugins: pluginsApi }
contextBridge.exposeInMainWorld('api', api)
`,
  'src/preload/plugins-bridge.ts': `import { ipcRenderer } from 'electron'

export const pluginsApi = {
  list: (): Promise<string[]> => ipcRenderer.invoke('plugins:list')
}
`,
  'src/renderer/plugin-list.ts': `import { callRuntimeRpc } from './runtime-client'

export async function showPlugins(host: string | null) {
  if (host === null) {
    return window.api.plugins.list()
  }
  return callRuntimeRpc(host, 'plugins.list')
}
`,
  'src/renderer/runtime-client.ts': `export function callRuntimeRpc(host: string, method: string) {
  return fetch(host, { method })
}
`,
  'mobile/src/plugins.ts': `export const loadPlugins = (client: Client) => client.sendRequest('plugins.list')
`,
  'src/main/ipc/plugins.ts': `import { ipcMain } from 'electron'
import { listPlugins } from '../plugins/plugin-list'

export function registerPlugins() {
  ipcMain.handle('plugins:list', async () => listPlugins())
}
`,
  'src/main/runtime/rpc/core.ts': 'export function defineMethod<T>(spec: T) { return spec }\n',
  'src/main/runtime/rpc/plugins.ts': `import { listPlugins } from '../../plugins/plugin-list'
import { defineMethod } from './core'

export const METHODS = [
  defineMethod({ name: 'plugins.list', handler: async () => listPlugins() })
]
`,
  'src/main/plugins/plugin-list.ts': `import { changes } from './changes'

export function listPlugins(): string[] {
  changes.emit('read')
  return []
}
`,
  'src/main/plugins/plugin-list.test.ts': `import { expect, it } from 'vitest'
import { listPlugins } from './plugin-list'

it('lists', () => {
  expect(listPlugins()).toEqual([])
})
`,
  'src/main/plugins/changes.ts': `import { EventEmitter } from 'node:events'

export const changes = new EventEmitter()
changes.on('read', () => audit())

export function watch() {
  changes.on('read', remember)
}

export function remember() {
  again()
}

function again() {
  remember()
}

function audit() {}
`
}

/** `lab.notes` asks `lab.index`, which registers one operation by name and the other in a loop. */
export const PLUGIN_WORKSPACE = {
  'plugins/notes/quirky-plugin.json': JSON.stringify({
    publisher: 'lab',
    id: 'notes',
    contributes: {
      tools: 'notes.tools',
      requests: [
        { pluginKey: 'lab.index', name: 'record', version: 1 },
        { pluginKey: 'lab.index', name: 'scope.start', version: 1 },
        { pluginKey: 'lab.gone', name: 'record', version: 1 }
      ],
      commands: [{ id: 'notes.tools', title: 'Notes' }]
    }
  }),
  'plugins/notes/src/worker.ts': `import { definePlugin } from '@quirky/plugin-sdk'
import { save } from './save'

export default definePlugin({
  prepare(registry) {
    registry.command('notes.tools', (context, input) => save(context, input))
  }
})
`,
  'plugins/notes/src/save.ts': `const INDEX = 'lab.index'

export async function save(context, input) {
  const send = (name: string, value: unknown) =>
    context.requests.send({ pluginKey: INDEX, name, version: 1, input: value })
  await send('record', input)
}
`,
  'plugins/index/quirky-plugin.json': JSON.stringify({
    publisher: 'lab',
    id: 'index',
    contributes: {
      provides: [
        { name: 'record', version: 1, handler: 'provide.record', consumers: ['lab.notes'] },
        {
          name: 'scope.start',
          version: 1,
          handler: 'provide.scope.start',
          consumers: ['lab.notes', 'quirky.host']
        }
      ]
    }
  }),
  'plugins/index/src/worker.ts': `import { definePlugin } from '@quirky/plugin-sdk'
import { record } from './record'
import { start } from './start'

export default definePlugin({
  prepare(registry) {
    registry.command('provide.record', async (_context, input) => record(input))
    for (const name of ['scope.start']) {
      registry.command(\`provide.\${name}\`, async (_context, input) => start(input))
    }
  }
})
`,
  'plugins/index/src/record.ts': 'export function record(input: unknown) { return input }\n',
  'plugins/index/src/start.ts': 'export function start(input: unknown) { return input }\n',
  'plugins/index/src/start.test.ts': `import { expect, it } from 'vitest'
import { start } from './start'

it('starts', () => {
  expect(start(1)).toBe(1)
})
`
}
