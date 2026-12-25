import { expect, it } from 'vitest'
import { extractModule } from './extract-module'
import { moduleFactsSchema } from './module-facts'

function handoffs(text: string) {
  const facts = moduleFactsSchema.parse(extractModule(text, 'ts'))
  return facts.handoffs.map(({ transport, role, certain, name, forwarded }) => ({
    transport,
    role,
    certain,
    name,
    ...(forwarded ? { forwarded } : {})
  }))
}

it('takes a channel from a literal, a constant, a template and the callers of a wrapper', () => {
  const found = handoffs(`import { ipcRenderer } from 'electron'
    import { SHARED } from './channels'
    const OWN = 'files:own'
    const ask = (channel: string) => ipcRenderer.invoke(channel)
    ask('files:asked')
    ipcRenderer.invoke('files:literal')
    ipcRenderer.invoke(OWN)
    ipcRenderer.invoke(SHARED)
    ipcRenderer.invoke(\`files:\${kind}\`)
    ipcRenderer.invoke(pick())`)
  const ipc = { transport: 'electron-ipc', role: 'send', certain: true }
  expect(found).toEqual([
    { ...ipc, name: { to: 'dynamic', reason: 'parameter' } },
    { ...ipc, name: { to: 'name', name: 'files:asked' }, forwarded: true },
    { ...ipc, name: { to: 'name', name: 'files:literal' } },
    { ...ipc, name: expect.objectContaining({ to: 'name', name: 'files:own' }) },
    { ...ipc, name: expect.objectContaining({ to: 'constant' }) },
    { ...ipc, name: { to: 'pattern', parts: ['files:', ''] } },
    { ...ipc, name: { to: 'dynamic', reason: 'computed' } }
  ])
})

it('marks a call that only looks like a known one as uncertain', () => {
  expect(
    handoffs(`import { defineMethod } from './core'
      defineMethod({ name: 'files.list', handler() {} })
      client.call('files.list')
      ipcMain.handle('files:list', list)`)
  ).toMatchObject([
    { transport: 'runtime-rpc', role: 'handle', certain: true },
    { transport: 'runtime-rpc', role: 'send', certain: false },
    { transport: 'electron-ipc', role: 'handle', certain: false }
  ])
})

it('leaves calls alone that share only a method name with a handoff', () => {
  expect(
    handoffs(`handler.call('some value')
      program.command('build', 'Builds the app')
      socket.send(message)
      list.on
      emit('saved')`)
  ).toEqual([])
})

it('keeps no string that is not the name of a contract', () => {
  const text = `import { ipcRenderer } from 'electron'
    ipcRenderer.invoke('a private sentence')
    ipcRenderer.invoke('https://private.example/token')
    bus.emit('private text ' + id)`
  expect(JSON.stringify(extractModule(text, 'ts'))).not.toContain('private')
})

it('reads what a plugin manifest declares', () => {
  const text = `{
  "publisher": "lab",
  "id": "index",
  "description": "Private words",
  "contributes": {
    "tools": "index.tools",
    "provides": [
      { "name": "record", "version": 2, "handler": "provide.record", "consumers": ["lab.notes"] }
    ],
    "requests": [{ "pluginKey": "lab.archive", "name": "append", "version": 1 }]
  }
}`
  const { state, plugin } = moduleFactsSchema.parse(extractModule(text, 'plugin'))
  expect(state).toBe('indexed')
  expect(plugin).toEqual({
    key: 'lab.index',
    declarations: [
      {
        kind: 'tool',
        name: 'index.tools',
        version: null,
        handler: 'index.tools',
        provider: null,
        consumers: [],
        range: [6, 13, 6, 26]
      },
      {
        kind: 'provides',
        name: 'record',
        version: 2,
        handler: 'provide.record',
        provider: null,
        consumers: ['lab.notes'],
        range: [8, 6, 8, 97]
      },
      {
        kind: 'request',
        name: 'append',
        version: 1,
        handler: null,
        provider: 'lab.archive',
        consumers: [],
        range: [10, 17, 10, 79]
      }
    ]
  })
  expect(extractModule('{ "name": "not a plugin" }', 'plugin').state).toBe('failed')
  expect(extractModule('{ broken', 'plugin').state).toBe('failed')
})
