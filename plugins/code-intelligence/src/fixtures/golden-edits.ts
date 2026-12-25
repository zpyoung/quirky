import { readFileSync } from 'node:fs'
import { join } from 'node:path'

type Files = Record<string, string>
/** Both sources have the same files, so that a folder can hold the earlier ones as buffers. */
type GoldenEdit = { before: Files; after: Files; kinds: string[] }

export const PLUGIN_PANELS = 'src/renderer/src/store/plugin-panels.ts'

const NET = "import { lock, send, store } from 'net-kit'\n"
const SAVE = 'export function save(user) {\n  if (user) {\n    send(user)\n  }\n}'

/** `plugin-panels.ts` before (a6470eca) or after (76e2985f) quirky#1319, byte for byte. */
export function pluginPanels(side: 'before' | 'after'): Files {
  // Vite rewrites a `new URL` with `import.meta.url` in DOM tests, and it no longer names the file.
  const file = join(import.meta.dirname, 'plugin-list-retry', `${side}.ts.txt`)
  return { [PLUGIN_PANELS]: readFileSync(file, 'utf8') }
}

function save(body: string): Files {
  return { 'src/a.ts': `${NET}export async function save(user) {\n${body}\n}` }
}

/** The edits every comparison has to read right, with the kinds of the changes they start with. */
export const GOLDEN_EDITS: Record<string, GoldenEdit> = {
  'the retry policy of quirky#1319': {
    before: pluginPanels('before'),
    after: pluginPanels('after'),
    kinds: ['retry_limit_changed', 'retry_condition_changed', 'retry_delay_changed']
  },
  'an inverted guard': {
    before: save('  if (user.ready) send(user)'),
    after: save('  if (!user.ready) send(user)'),
    kinds: ['guard_inverted']
  },
  'a removed catch': {
    before: save('  try {\n    await send(user)\n  } catch {}'),
    after: save('  await send(user)'),
    kinds: ['catch_removed']
  },
  'a moved function': {
    before: { 'src/a.ts': `${NET}${SAVE}`, 'src/b.ts': 'export {}' },
    after: { 'src/a.ts': 'export {}', 'src/b.ts': `${NET}${SAVE}` },
    kinds: ['function_moved']
  },
  'an edited comment': {
    before: save('  // Once.\n  send(user)'),
    after: save('  // Once, for now.\n\n  send(user)'),
    kinds: []
  },
  'an ambiguous split': {
    before: save('  lock(user)\n  send(user)\n  store(user)\n  store.flush()'),
    after: {
      'src/a.ts': `${NET}export function saveRemote(user) {\n  lock(user)\n  send(user)\n}
export function saveLocal(user) {\n  store(user)\n  store.flush()\n}`
    },
    kinds: ['match_ambiguous']
  },
  'another asynchronous order': {
    before: save('  await lock(user)\n  await send(user)'),
    after: save('  await send(user)\n  await lock(user)'),
    kinds: ['order_changed']
  }
}
