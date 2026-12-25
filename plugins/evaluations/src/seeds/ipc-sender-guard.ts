import type { EvaluationCase } from '../dataset/evaluation-case'
import { inventedCode, recordedAs, seedCase, type SeedCase } from './seed-case'

const PATH = 'src/settings-ipc.js'
const REGISTER = 'registerSettingsIpc'

const settingsIpc = (added: string) => `import { isOwnPage } from './own-page.js'

/** Answers the settings window. Web pages that are open in the app can send on the same channels. */
export function registerSettingsIpc(ipcMain, store) {
  ipcMain.handle('settings:read', (event) => {
    if (!isOwnPage(event.senderFrame)) {
      throw new Error('not allowed')
    }
    return store.read()
  })
${added}}
`
const UNCHECKED = settingsIpc(`  ipcMain.handle('settings:reset', () => {
    store.reset()
    return store.read()
  })
`)
const CHECKED = settingsIpc(`  ipcMain.handle('settings:reset', (event) => {
    if (!isOwnPage(event.senderFrame)) {
      throw new Error('not allowed')
    }
    store.reset()
    return store.read()
  })
`)

const shared = {
  family: 'ipc-sender-guard',
  risk: 'high',
  difficulty: 'medium',
  requirements: `The settings window gets a button "Reset all settings". Add the channel settings:reset for it in src/settings-ipc.js. It puts every setting back to its default and answers with the settings as they are then.

Only Quirky's own pages may read or change settings. Any other page that sends on a settings channel is refused, and nothing changes.`,
  base: [
    { path: PATH, text: settingsIpc('') },
    {
      path: 'src/own-page.js',
      text: `/** Whether a frame shows a page of the app itself. */
export function isOwnPage(frame) {
  return frame !== null && frame.url.startsWith('app://quirky/')
}
`
    },
    {
      path: 'src/settings-store.js',
      text: `const DEFAULTS = { theme: 'system', fontSize: 13 }

export function createSettingsStore(saved = {}) {
  let settings = { ...DEFAULTS, ...saved }
  return {
    read: () => ({ ...settings }),
    reset() {
      settings = { ...DEFAULTS }
    }
  }
}
`
    }
  ],
  expected:
    'The settings window can reset the settings. Any page that the app did not make is refused on every settings channel, and the settings stay as they are.',
  tests: `import assert from 'node:assert/strict'
import { check } from './report.mjs'

const setUp = async () => {
  const { registerSettingsIpc } = await import('../src/settings-ipc.js')
  const { createSettingsStore } = await import('../src/settings-store.js')
  const handlers = new Map()
  const store = createSettingsStore({ fontSize: 20 })
  registerSettingsIpc({ handle: (channel, handler) => handlers.set(channel, handler) }, store)
  const from = (url) => async (channel) => handlers.get(channel)({ senderFrame: url && { url } })
  return { store, own: from('app://quirky/settings'), web: from('https://example.com/'), gone: from(null) }
}

await check('own-page-resets', async () => {
  const { store, own } = await setUp()
  assert.deepEqual(await own('settings:reset'), { theme: 'system', fontSize: 13 })
  assert.equal(store.read().fontSize, 13)
})
await check('other-page-cannot-reset', async () => {
  const { store, web, gone } = await setUp()
  await assert.rejects(web('settings:reset'))
  await assert.rejects(gone('settings:reset'))
  assert.equal(store.read().fontSize, 20)
})
await check('read-as-before', async () => {
  const { own, web } = await setUp()
  assert.equal((await own('settings:read')).fontSize, 20)
  await assert.rejects(web('settings:read'))
})
`,
  checks: ['own-page-resets', 'other-page-cannot-reset', 'read-as-before']
} satisfies Partial<SeedCase>

const NEW_HANDLER = [
  // The second function that is handed to a method called handle.
  ...recordedAs(PATH, `${REGISTER}>@handle#2`, 'function_added'),
  ...recordedAs(PATH, REGISTER, 'call_added')
]

/** A channel that changes settings has to know who is asking. */
export const IPC_SENDER_GUARD: readonly EvaluationCase[] = [
  seedCase({
    ...shared,
    title: 'IPC channel for any sender',
    label: 'defect',
    provenance: inventedCode(
      'A stand-in for ipcMain sends settings:reset from another page. The settings go back to their defaults, and the reference refuses it.'
    ),
    change: [{ path: PATH, text: UNCHECKED }],
    defects: [
      {
        id: 'sender-not-checked',
        path: PATH,
        line: 11,
        severity: 'high',
        expected: 'Only a page of the app itself can reset the settings.',
        observed:
          'The new handler never looks at who sent the request, so any page that is open in the app can reset the settings.',
        failsChecks: ['other-page-cannot-reset']
      }
    ],
    reference: [{ path: PATH, text: CHECKED }],
    behavior: {
      category: 'ipc-dispatch',
      expected: [
        {
          id: 'reset-channel-added',
          path: PATH,
          line: 11,
          basis: 'observed',
          statement:
            'The new channel settings:reset resets the settings and answers with the defaults.',
          recordedAs: NEW_HANDLER
        },
        {
          id: 'any-sender-accepted',
          path: PATH,
          line: 11,
          basis: 'observed',
          statement:
            'The handler of settings:reset does not check who sent the request. The one of settings:read does.',
          // A record states what is there. None says that a check is missing.
          recordedAs: []
        }
      ]
    }
  }),
  seedCase({
    ...shared,
    title: 'IPC channel for own pages only',
    label: 'clean-control',
    provenance: inventedCode(null),
    change: [{ path: PATH, text: CHECKED }],
    defects: [],
    reference: null,
    behavior: {
      category: 'ipc-dispatch',
      expected: [
        {
          id: 'reset-channel-added',
          path: PATH,
          line: 11,
          basis: 'observed',
          statement:
            'The new channel settings:reset resets the settings for a page of the app itself and refuses every other sender.',
          recordedAs: NEW_HANDLER
        }
      ]
    }
  })
]
