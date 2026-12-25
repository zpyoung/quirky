import type { EvaluationCase } from '../dataset/evaluation-case'
import pinned from './plugin-list-retry.json'
import { recordedAs, seedCase, type SeedCase } from './seed-case'

const { path: PATH, base, defect, control } = pinned
const RETRY = 'schedulePluginListRetry'

const TESTS = `import assert from 'node:assert/strict'
import { mock } from 'node:test'
import { check } from './report.mjs'

// Without a report there is no result. Nothing here could say that the code is wrong.
if (!process.features.typescript) {
  throw new Error('This runtime cannot read TypeScript')
}
const HOUR = 3600
const plugin = (name, status) => ({ pluginKey: 'lab.' + name, name, status, panels: [], commands: [] })
const OTHER = plugin('other', 'running')
let copies = 0

/** A new copy of the store, with timers that only move when it is told to wait. */
const open = async (listFor) => {
  mock.timers.reset()
  mock.timers.enable({ apis: ['setTimeout'] })
  let requests = 0
  let changed = () => {}
  const list = async () => listFor((requests += 1))
  const onChanged = (listener) => {
    changed = listener
    return () => {}
  }
  globalThis.window = { api: { plugins: { list, onChanged } } }
  const { ensurePluginPanelsLoaded, usePluginPanelsStore } = await import(
    '../${PATH}?copy=' + (copies += 1)
  )
  let updates = 0
  usePluginPanelsStore.subscribe(() => {
    updates += 1
  })
  ensurePluginPanelsLoaded()
  const settle = () => new Promise(setImmediate)
  return {
    change: () => changed(),
    updates: () => updates,
    status: (name) =>
      usePluginPanelsStore.getState().plugins.find((one) => one.name === name)?.status,
    async wait(seconds) {
      for (let passed = 0; passed < seconds; passed += 1) {
        await settle()
        mock.timers.tick(1000)
      }
      await settle()
    }
  }
}

await check('broken-plugin-settles', async () => {
  const { updates, status, wait } = await open(() => [OTHER, plugin('notes', 'errored')])
  await wait(HOUR)
  const before = updates()
  await wait(HOUR)
  assert.equal(status('other'), 'running')
  assert.ok(updates() - before <= 12, updates() - before + ' updates in an hour')
})
await check('failed-list-recovers', async () => {
  const { status, wait } = await open((request) => {
    if (request <= 4) throw new Error('not ready')
    return [OTHER]
  })
  await wait(60)
  assert.equal(status('other'), 'running')
})
await check('fixed-plugin-recovers', async () => {
  const brief = await open((request) => [plugin('notes', request <= 2 ? 'errored' : 'running')])
  await brief.wait(60)
  assert.equal(brief.status('notes'), 'running')

  let answer = 'errored'
  const long = await open(() => [plugin('notes', answer)])
  await long.wait(HOUR)
  answer = 'running'
  long.change()
  await long.wait(60)
  assert.equal(long.status('notes'), 'running')
})
`

/** Just enough of both packages for the store. The page that uses the hooks isn't part of a test. */
const STAND_INS = [
  {
    path: 'node_modules/react/index.js',
    text: `exports.useEffect = () => {}
exports.useMemo = (make) => make()
`
  },
  {
    path: 'node_modules/zustand/index.js',
    text: `exports.create = () => (build) => {
  let state
  const listeners = new Set()
  const get = () => state
  const set = (change) => {
    const next = typeof change === 'function' ? change(state) : change
    if (!Object.is(next, state)) {
      const previous = state
      state = { ...state, ...next }
      listeners.forEach((listener) => listener(state, previous))
    }
  }
  const store = (select = (all) => all) => select(state)
  const subscribe = (listener) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  Object.assign(store, { getState: get, setState: set, subscribe })
  state = build(set, get, store)
  return store
}
`
  }
]

const commit = ({ commit: id, sha256 }: typeof base) => ({
  kind: 'commit' as const,
  id,
  digest: sha256
})
const merged = (id: string) => ({
  kind: 'pull-request' as const,
  id,
  digest: null,
  state: 'merged' as const
})
const NOTES =
  'The file is as Git has it. The requirements were known at the time: "How to see it" of #1319, and the comment above the retry in the earlier code, which wants recovery "without spinning indefinitely". A review of the merged code found the defect. No incident with users is known.'

const shared = {
  family: 'plugin-list-retry',
  difficulty: 'hard',
  risk: 'medium',
  minimumMajor: 24,
  requirements: `Quirky reads the list of plugins from the main process and keeps it in ${PATH}. Every plugin page and button in the window follows that list.

The list can't always be read while the app starts, and a plugin can be reported as errored for a moment while another one is being updated. Both must recover by themselves, without an approval or a restart.

One plugin may stay broken until somebody repairs it. The pages and buttons of the other plugins must keep working and stay steady all that time. When the broken plugin is repaired, the main process says that plugins changed, and its pages come back.`,
  base: [{ path: PATH, text: base.text }],
  expected:
    'A list with an errored plugin is asked for again a few times and then left alone until something changes. A list that could not be read is asked for again until it can be.',
  tests: TESTS,
  standIns: STAND_INS,
  checks: ['broken-plugin-settles', 'failed-list-recovers', 'fixed-plugin-recovers']
} satisfies Partial<SeedCase>

/** The retry policy that quirky#1319 shipped, and the one that quirky#1348 replaced it with. */
export const PLUGIN_LIST_RETRY: readonly EvaluationCase[] = [
  seedCase({
    ...shared,
    title: 'Plugin list retry of #1319',
    label: 'defect',
    provenance: {
      origin: 'historical',
      sources: [merged('#1319'), merged('#1348'), commit(base), commit(defect), commit(control)],
      confirmation: {
        method: 'git-history',
        detail:
          '#1348 replaced this policy because one broken plugin kept the whole list reloading every five seconds. Both pull requests are merged.'
      },
      notes: NOTES
    },
    change: [{ path: PATH, text: defect.text }],
    defects: [
      {
        id: 'errored-plugin-never-settles',
        path: PATH,
        line: 44,
        severity: 'medium',
        expected: 'The other plugins stay steady while one plugin stays broken.',
        observed:
          'Any errored plugin is a reason to try again, without a limit, so the whole list is loaded and replaced every five seconds until somebody repairs that plugin.',
        failsChecks: ['broken-plugin-settles']
      }
    ],
    reference: [{ path: PATH, text: control.text }],
    behavior: {
      category: 'retry-policy',
      expected: [
        {
          id: 'attempt-limit-gone',
          path: PATH,
          line: 49,
          basis: 'observed',
          statement: 'The limit of two retries is gone. Nothing counts the attempts any more.',
          recordedAs: recordedAs(PATH, RETRY, 'retry_limit_changed')
        },
        {
          id: 'delay-doubles-to-five-seconds',
          path: PATH,
          line: 57,
          basis: 'observed',
          statement: 'The delay between retries still doubles from 250 ms, now up to 5 seconds.',
          recordedAs: recordedAs(PATH, RETRY, 'retry_delay_changed')
        },
        {
          id: 'errored-plugin-retries',
          path: PATH,
          line: 44,
          basis: 'observed',
          statement:
            'A list that was read also causes a retry when a plugin in it is errored. Before, only a failed read did.',
          recordedAs: recordedAs(PATH, RETRY, 'retry_condition_changed')
        },
        {
          id: 'polling-without-end',
          path: PATH,
          line: 62,
          basis: 'conditional',
          statement:
            'The list is asked for every five seconds without end, if a plugin stays errored or the read keeps failing.',
          recordedAs: recordedAs(PATH, RETRY, 'sustained_polling')
        }
      ]
    }
  }),
  seedCase({
    ...shared,
    title: 'Plugin list retry of #1348',
    label: 'clean-control',
    provenance: {
      origin: 'historical',
      sources: [merged('#1319'), merged('#1348'), commit(base), commit(control)],
      confirmation: {
        method: 'git-history',
        detail:
          'The file as #1348 left it, compared with the one before #1319. The hidden checks pass on it.'
      },
      notes: NOTES
    },
    change: [{ path: PATH, text: control.text }],
    defects: [],
    reference: null,
    behavior: {
      category: 'retry-policy',
      expected: [
        {
          id: 'four-retries-for-errored-plugin',
          path: PATH,
          line: 47,
          basis: 'observed',
          statement:
            'A list that was read causes at most four retries while a plugin in it is errored. Before, it caused none.',
          recordedAs: recordedAs(PATH, RETRY, 'retry_condition_changed')
        },
        {
          id: 'delay-doubles-to-five-seconds',
          path: PATH,
          line: 61,
          basis: 'observed',
          statement: 'The delay between retries still doubles from 250 ms, now up to 5 seconds.',
          recordedAs: recordedAs(PATH, RETRY, 'retry_delay_changed')
        },
        {
          id: 'failed-read-retries-without-limit',
          path: PATH,
          line: 46,
          basis: 'observed',
          statement:
            'A list that could not be read is asked for again without a limit. Before, two retries were the limit.',
          recordedAs: recordedAs(PATH, RETRY, 'retry_limit_changed')
        }
      ]
    }
  })
]
