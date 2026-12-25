import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { eventually } from './harness-bridge-host.mjs'
import {
  GREETING_FILES,
  MANY_USERS,
  NOTE_FILES,
  ownershipMap,
  SHARED_INTERFACE,
  TWO_HOPS,
  TWO_TARGETS
} from './impact-fixture-projects.mjs'
import { PLUGIN_WORKSPACES } from './running-code-intelligence.mjs'
import { ask, blocks, call, callsAsTold } from './told-tool-calls.mjs'

const IMPACT = 'quirky_change_impact'
const TRACE = 'quirky_trace_flow'
const STATUS = 'status:quirky:change-impact'
const ORDINARY = /Use the code navigation tools, grep, find and read instead\./
const GREETER = GREETING_FILES.greeter
const NOTES = { path: NOTE_FILES.window, symbol: 'showNotes' }
/** A model writes the cursor or a step ID it was given; the script takes them from the last answer. */
const [CURSOR, STEP] = ['<cursor>', '<step>']

const edit = (path, oldText, newText) => call('edit', { path, edits: [{ oldText, newText }] })
const newParameter = edit(GREETER, ' greet(name: string)', ' greet(name: string, tongue: string)')
const otherBody = edit(GREETER, 'name.trim()', 'name.trimEnd()')

const results = (body) =>
  blocks(body).flatMap(({ type, content }) =>
    type === 'tool_result' ? [Array.isArray(content) ? content[0].text : content] : []
  )
async function told(chat, ...calls) {
  await ask(chat, ...calls)
  return results(chat.requests().at(-1)).slice(-calls.length)
}
const toolsShown = (chat) =>
  chat
    .requests()
    .at(-1)
    .tools.map(({ name }) => name)
    .filter((name) => name.startsWith('quirky_'))
const status = async (chat) => (await chat.agentData(STATUS))?.head

/** What Pi keeps of each call beside its text, oldest first. */
const details = (chat, name) =>
  Object.entries(JSON.parse(chat.savedSessions()))
    .toSorted()
    .flatMap(([, text]) => text.split('\n').filter(Boolean))
    .map((line) => JSON.parse(line).message)
    .filter((message) => message?.role === 'toolResult' && message.toolName === name)
    .map((message) => message.details)

/** Opens a chat on `files` whose host has the plugin and the language servers. */
async function open(
  { host, openAnother, plugin },
  files,
  { modules = ['change-impact'], worktree = false, remote = false, beforeCall, ...options } = {}
) {
  const chat = await openAnother({
    files,
    worktree,
    capabilities: host.pluginHarnessSources(plugin.service),
    reply: async (request) => {
      const reply = callsAsTold(request)
      const [next] = reply.toolCalls ?? []
      if (!next) {
        return reply
      }
      await beforeCall?.(next)
      const given = results(request.body).join('\n')
      const cursor = given
        .match(/cursor "([^"]+)"/g)
        ?.at(-1)
        ?.slice(8, -1)
      const step = given
        .match(/\[([a-f0-9]{12})\]/g)
        ?.at(-1)
        ?.slice(1, -1)
      const input = JSON.stringify(next.input).replace(CURSOR, cursor).replace(STEP, step)
      return { toolCalls: [{ ...next, input: JSON.parse(input) }] }
    },
    ...options
  })
  plugin.place(worktree ? 'git-worktree' : 'folder', chat.project, { remote })
  await chat.decide('extension', { modules, allowUntested: true })
  await chat.start()
  return chat
}

/** Notes what a chat asks the plugin, and can hold one operation until `release`. */
function watchCalls(service) {
  const invoke = service.invokeCommand
  const names = []
  let gate = null
  service.invokeCommand = async (...args) => {
    const { method, name } = args[2]
    if (method === 'call') {
      names.push(name)
      if (gate?.name === name) {
        gate.reached.resolve()
        await gate.released.promise
      }
    }
    return invoke.apply(service, args)
  }
  return {
    names,
    hold(name) {
      const [reached, released] = [Promise.withResolvers(), Promise.withResolvers()]
      gate = { name, reached, released }
      return {
        reached: reached.promise,
        release: () => {
          gate = null
          released.resolve()
        }
      }
    }
  }
}

export const changeImpactCases = [
  {
    title:
      'a changed shared interface leads to the consumer it breaks, on every surface it reaches',
    async run(rig) {
      const chat = await open(rig, SHARED_INTERFACE)
      const [, found, again, , same, whole, step] = await told(
        chat,
        newParameter,
        call(IMPACT, {}),
        call(IMPACT, {}),
        edit(GREETING_FILES.clock, '1', '2'),
        call(IMPACT, { path: GREETER, symbol: 'greetAll' }),
        call(IMPACT, { path: GREETER, symbol: 'greetAll', repeat: true }),
        call(IMPACT, { step: STEP })
      )
      assert.match(found, /Suggestions, not test results or approvals\./)
      assert.match(found, /greeter\.ts:1 Greeter: signature changed/)
      assert.match(found, /greeter\.ts:9 greetAll: uses a type here that changed/)
      assert.match(
        found,
        /New compiler errors.*\n {2}src\/main\/desktop-greeter\.ts:4:18 error TS2554/
      )
      assert.match(found, /Depends on it \(desktop-main 1, mobile 1, runtime 1\):/)
      assert.match(found, /\] src\/main\/desktop-greeter\.ts:1 .* imports Greeter/)
      assert.match(found, /\] src\/main\/runtime\/runtime-greeter\.ts:1 .* imports Greeter/)
      assert.match(
        found,
        /\] mobile\/src\/phone-greeter\.ts:3 greetPhones \(mobile\) calls greetAll/
      )
      const [{ tests, answer }] = details(chat, IMPACT)
      assert.deepEqual(tests.map(({ path }) => path).toSorted(), [
        'mobile/src/phone-greeter.test.ts',
        GREETING_FILES.desktopTest
      ])
      assert.match(found, /desktop-greeter\.test\.ts:3 imports .*; inferred/)
      assert.match(found, /Likely tests, none of them run:/)
      assert.deepEqual(
        answer.checks.map(({ id }) => id),
        ['greeter-tests']
      )
      assert.match(
        found,
        /Checks .*, none of them run:\n {2}greeter-tests: Greeter tests; can run here/
      )
      assert.doesNotMatch(found, /clock/)
      assert.match(found, /Owners: no ownership metadata covers this\./)
      assert.match(found, /Not in this answer:\n {2}who uses the code in files that only import/)

      assert.match(again, /^Still the same as your last quirky_change_impact answer/)
      assert.ok(again.length < found.length / 4)
      assert.match(same, /greetPhones \(mobile\) calls greetAll/)
      assert.equal(whole, same)
      assert.match(step, /\nCited:\n {2}\w+ \S+:\d+ \(version [a-f0-9]{12}\)/)
      assert.equal(await status(chat), undefined)
    }
  },
  {
    title: 'a private refactor names nobody who has to change, and only tests that reach the code',
    async run(rig) {
      const chat = await open(rig, SHARED_INTERFACE)
      const [, found, , later] = await told(
        chat,
        otherBody,
        call(IMPACT, {}),
        edit(GREETER, 'function trimmed', '// Names come from people.\nfunction trimmed'),
        call(IMPACT, {})
      )
      assert.match(found, /trimmed: signature unchanged, only its code changed \(not exported\)/)
      assert.match(found, /No new compiler errors in the 1 file checked\./)
      assert.match(found, /Depends on it: nothing in the index\./)
      assert.match(found, /\d+ other places? uses? code that still promises the same\./)
      const [{ tests, answer }] = details(chat, IMPACT)
      assert.deepEqual(
        tests.map(({ path }) => path),
        ['mobile/src/phone-greeter.test.ts']
      )
      assert.deepEqual(
        answer.steps.filter(({ direction }) => direction !== 'start'),
        []
      )
      assert.doesNotMatch(found, /clock/)
      assert.match(later, /trimmed: signature unchanged/)
    }
  },
  {
    title: 'a name that is gone still leads to who used it, and only a new answer comes in full',
    async run(rig) {
      const chat = await open(rig, SHARED_INTERFACE)
      const exported = 'export function greetAll'
      const [, found, , same] = await told(
        chat,
        edit(GREETER, exported, 'function greetAll'),
        call(IMPACT, {}),
        edit(GREETER, '(trimmed(name)))\n}', '(trimmed(name)))\n}\n// The end.'),
        call(IMPACT, {})
      )
      assert.match(found, /greeter\.ts:9 greetAll: removed/)
      assert.match(found, /greetPhones \(mobile\) calls greetAll; before your edits/)
      assert.match(found, /mobile\/src\/phone-greeter\.ts:1:\d+ error TS2459/)
      assert.match(same, /^Still the same as your last .* no longer work\. Set repeat/)
    }
  },
  {
    title: 'a git worktree with an ownership map gets its rule, and one without says so',
    async run(rig) {
      const digest = createHash('sha256').update(SHARED_INTERFACE[GREETER]).digest('hex')
      const files = {
        ...SHARED_INTERFACE,
        'config/ownership-map.json': JSON.stringify(ownershipMap(GREETER, digest))
      }
      const chat = await open(rig, files, { worktree: true })
      const [known, , stale] = await told(
        chat,
        call(IMPACT, { path: GREETER, symbol: 'greetAll' }),
        otherBody,
        call(IMPACT, {})
      )
      const owner =
        /Owners, from the project’s ownership map:\n {2}greeting\.one-greeter \(greetings\): .*every surface/
      assert.match(known, owner)
      assert.doesNotMatch(known, /The map is older/)
      assert.match(stale, owner)
      assert.match(stale, /The map is older than the code\./)

      const plain = await open(rig, { 'src/one.js': 'export const one = () => 1\n' })
      const [found] = await told(plain, call(IMPACT, { path: 'src/one.js' }))
      assert.match(found, /Owners: no ownership metadata covers this\./)
      assert.match(found, /Likely tests: none found\./)
      assert.ok(plain.projectUnchanged())
    }
  },
  {
    title: 'a question over two processes has the same steps and omissions as in the shared API',
    async run(rig) {
      const chat = await open(rig, TWO_HOPS)
      const contract = { transport: 'electron-ipc', name: 'notes:list' }
      const [flow, upstream] = await told(chat, call(TRACE, NOTES), call(IMPACT, { contract }))
      const { grant: projectKey, id: workspaceId } = PLUGIN_WORKSPACES.folder
      for (const [name, start, text] of [
        ['trace_flow', NOTES, flow],
        ['change_impact', contract, upstream]
      ]) {
        const [own] = details(chat, `quirky_${name}`)
        const shared = await rig.plugin.readShared(name, projectKey, {
          index: { generationId: own.generation },
          start
        })
        assert.ok(shared.available)
        const { result: value } = shared
        assert.equal(value.status, 'ok')
        assert.equal(value.generation.source.workspaceId, workspaceId)
        assert.deepEqual(
          own.steps,
          value.steps.map(({ id }) => id)
        )
        const { dynamicCalls, unvisited } = value.omitted
        assert.equal(unvisited, 0)
        assert.deepEqual(value.limits, [])
        assert.deepEqual(
          own.answer.gaps,
          dynamicCalls > 0
            ? [`calls whose target is only known when the code runs: ${dynamicCalls}`]
            : []
        )
        assert.ok(value.steps.every(({ id }) => text.includes(`[${id.slice(0, 12)}]`)))
      }
      const [{ steps, answer }] = details(chat, TRACE)
      assert.equal(steps.length, 3)
      assert.equal(answer.gaps.length, 1)
      assert.match(
        flow,
        /note-list\.ts:4 may call registerNotes>@handle .*; via electron-ipc notes:list/
      )
      assert.match(
        flow,
        /notes\.ts:5 calls listNotes .* at src\/main\/notes\/note-store\.ts:3; 2 steps/
      )
      assert.match(upstream, /showNotes \(desktop-renderer\)/)
    }
  },
  {
    title: 'a call with two possible targets keeps both, beside what the language server finds',
    async run(rig) {
      const chat = await open(rig, TWO_TARGETS)
      const [flow, upstream, step] = await told(
        chat,
        call(TRACE, { path: 'src/save-button.ts', symbol: 'pressSave' }),
        call(IMPACT, { path: 'src/disk-store.ts', symbol: 'save' }),
        call(IMPACT, { step: STEP })
      )
      const inferred = /inferred, ambiguous: the name has several targets/
      for (const store of ['disk', 'cloud']) {
        const line = flow.split('\n').find((one) => one.includes(`at src/${store}-store.ts:1`))
        assert.match(line, /src\/save-button\.ts:4 may call save/)
        assert.match(line, inferred)
        assert.match(line, /; the language server finds src\/disk-store\.ts:1$/)
      }
      assert.match(upstream, /src\/save-button\.ts:4 pressSave \(other\) may call save; inferred/)
      assert.match(upstream, /could also be src\/cloud-store\.ts#save/)
      assert.match(step, /Could also be:\n {2}src\/cloud-store\.ts#save/)
      assert.ok(chat.projectUnchanged())
    }
  },
  {
    title: 'without the plugin the tools go, and ordinary navigation answers with its limits named',
    async run(rig) {
      const { plugin, servers } = rig
      const off = { path: 'src/disk-store.ts', symbol: 'save' }
      const chat = await open(rig, TWO_TARGETS, {
        beforeCall: ({ input }) => input.path === off.path && plugin.setGrants([])
      })
      const watched = watchCalls(plugin.service)
      const [before, after] = await told(
        chat,
        call(TRACE, { path: 'src/save-button.ts', symbol: 'pressSave' }),
        call(IMPACT, off)
      )
      assert.match(before, /The flow/)
      const asked = watched.names.length
      assert.match(after, /isn’t granted to this project/)
      assert.match(after, ORDINARY)
      assert.match(after, /Direct uses only, from the language server\./)
      assert.match(after, /3 references .*src\/save-button\.ts .*\n {2}1:10-14\n {2}4:10-14/s)
      assert.equal(servers.started.length, 1)
      await eventually('the status to say so', async () =>
        /has no grant for this project/.test((await status(chat)) ?? '')
      )
      await chat.send('What is there?')
      assert.deepEqual(toolsShown(chat), [])
      assert.equal(watched.names.length, asked)
      // Nothing of an index is left behind in the workspace or with Pi.
      assert.ok(chat.projectUnchanged())
      assert.equal(Object.keys(JSON.parse(chat.savedSessions())).length, 1)

      const none = await open(withDiscovered(rig, []), TWO_HOPS)
      await none.send('Hello')
      assert.deepEqual(toolsShown(none), [])
      assert.match(await status(none), /needs the Code Intelligence plugin/)
    }
  },
  {
    title:
      'a grant taken back in the middle of a turn ends its cursors, also once it is given again',
    async run(rig) {
      const { plugin } = rig
      const all = Object.values(PLUGIN_WORKSPACES).map(({ grant }) => grant)
      const grants = [null, null, [], null, all, null, null]
      const chat = await open(rig, MANY_USERS, {
        beforeCall: () => {
          const next = grants.shift()
          return next && plugin.setGrants(next)
        }
      })
      const start = { path: 'src/count.ts', symbol: 'count' }
      const [first, second, refused, step, back, fresh, more] = await told(
        chat,
        call(IMPACT, start),
        call(IMPACT, { cursor: CURSOR }),
        call(IMPACT, { cursor: CURSOR }),
        call(IMPACT, { step: STEP }),
        call(IMPACT, { cursor: CURSOR }),
        call(IMPACT, { ...start, repeat: true }),
        call(IMPACT, { cursor: CURSOR })
      )
      const listed = (text) => text.match(/\[[a-f0-9]{12}\]/g) ?? []
      assert.equal(listed(first).length, 16)
      assert.equal(listed(second).length, 16)
      assert.equal(new Set([...listed(first), ...listed(second)]).size, 32)
      assert.match(second, /\d+ more steps: call again with cursor/)
      for (const text of [refused, step]) {
        assert.match(
          text,
          /isn’t granted to this project, so nothing it said earlier can be read on/
        )
        assert.deepEqual(listed(text), [])
      }
      assert.match(back, /That answer can’t be read on: .*Ask the question again\./)
      assert.equal(listed(fresh).length, 16)
      assert.equal(listed(more).length, 16)
    }
  },
  {
    title: 'changed source ends a cursor and its steps, and pages end where the answer does',
    async run(rig) {
      const chat = await open(rig, MANY_USERS)
      const start = { path: 'src/count.ts', symbol: 'count' }
      const next = call(IMPACT, { cursor: CURSOR })
      const [, , last, first, , stale, step] = await told(
        chat,
        call(IMPACT, start),
        next,
        next,
        call(TRACE, { path: 'src/user-1.ts' }),
        call('bash', { command: "echo 'export const more = 1' >> src/count.ts" }),
        next,
        call(IMPACT, { step: STEP })
      )
      assert.match(last, /That is everything\.$/)
      assert.match(first, /The flow/)
      assert.match(stale, /the source, the index or a grant changed since/)
      assert.match(step, /the source, the index or a grant changed since/)
      const [, shown, everything] = details(chat, IMPACT)
      assert.equal(shown.remaining + 32, 41)
      assert.equal(everything.cursor, null)
    }
  },
  {
    title: 'stopping the run stops the index it waits for, and the next question works',
    async run(rig) {
      const { plugin, servers } = rig
      const watched = watchCalls(plugin.service)
      const chat = await open(rig, SHARED_INTERFACE)
      const question = call(IMPACT, { path: GREETER, symbol: 'greetAll' })
      const stopAt = async (hold, ...calls) => {
        const before = (await chat.turns()).length
        const stopped = ask(chat, ...calls).catch(({ message }) => message)
        await hold.reached
        await chat.cancel()
        await stopped
        assert.notEqual((await chat.turns())[before].outcome, 'success')
      }
      const indexing = watched.hold('refresh_index')
      await stopAt(indexing, question)
      await eventually('the index to be told', () => watched.names.includes('cancel_refresh'))
      indexing.release()
      const [works] = await told(chat, question)
      assert.match(works, /greetPhones \(mobile\) calls greetAll/)

      const checking = servers.hold()
      await stopAt(checking, newParameter, call(IMPACT, {}))
      checking.release()
      const [found] = await told(chat, call(IMPACT, {}))
      assert.match(found, /desktop-greeter\.ts:4:18 error TS2554/)
    }
  },
  {
    title:
      'tool selection offers each question once, and the plugin’s own tools where the module is off',
    async run(rig) {
      const both = await open(rig, TWO_HOPS, { modules: ['change-impact', 'tool-selection'] })
      const query = { query: 'trace_flow change_impact list_modules' }
      const [found, flow] = await told(both, call('quirky_find_tools', query), call(TRACE, NOTES))
      const covered =
        /Not added: quirky__code-intelligence__trace_flow, because quirky_trace_flow asks/
      assert.match(found, covered)
      const shown = toolsShown(both)
      assert.ok(shown.includes('quirky__code-intelligence__list_modules'), shown.join(' '))
      assert.ok(!shown.some((name) => /__(trace_flow|change_impact)$/.test(name)), shown.join(' '))
      assert.equal(shown.filter((name) => name === TRACE).length, 1)
      assert.match(flow, /via electron-ipc notes:list/)

      const answers = async (args, answer) =>
        both.send(`/quirky-tools ${args}`, async () =>
          answer.test((await both.agentData('notice:latest'))?.head ?? '')
        )
      await answers(
        'pin quirky__code-intelligence__trace_flow',
        /asks .* already, so it wasn’t pinned/
      )
      await answers('edit', /Tools for: edit/)
      await both.send('What is there?')
      assert.ok(toolsShown(both).includes(IMPACT))

      const alone = await open(rig, TWO_HOPS, { modules: ['tool-selection'] })
      const raw = 'quirky__code-intelligence__'
      const { grant: workspaceId } = PLUGIN_WORKSPACES.folder
      const [, answered] = await told(
        alone,
        call('quirky_find_tools', { query: 'trace_flow index_status' }),
        call(`${raw}trace_flow`, { index: { workspaceId }, start: NOTES })
      )
      assert.ok(toolsShown(alone).includes(`${raw}trace_flow`), toolsShown(alone).join(' '))
      // Its own index answers here only because the chat before asked for one of the same source.
      assert.match(answered, /^\{"status":"ok".*notes:list/)
    }
  },
  {
    title: 'later questions show only once a provider lists them, and an older provider is refused',
    async run(rig) {
      const plain = await open(rig, TWO_HOPS)
      const [without] = await told(plain, call(TRACE, NOTES))
      assert.doesNotMatch(without, /compare_behavior/)

      // No release answers this yet, so only the manifest the host reads says it does.
      const listsMore = rig.plugin.service.getDiscovered().map((plugin) => {
        const { manifest } = structuredClone({ manifest: plugin.manifest })
        manifest.contributes.provides.push({ name: 'compare_behavior', version: 1 })
        manifest.contributes.avatarReadActions.push('compare_behavior')
        return { ...plugin, manifest }
      })
      const offering = await open(withDiscovered(rig, listsMore), TWO_HOPS)
      const [offered] = await told(offering, call(TRACE, NOTES))
      assert.match(offered, /The plugin also answers compare_behavior for index [a-f0-9]{32}/)

      await rig.withPlugin(
        ({ contributes, requires }) => {
          delete contributes.avatarActions
          delete contributes.avatarReadActions
          delete requires.avatarActions
          delete requires.avatarReadActions
        },
        async (plugin) => {
          const chat = await open({ ...rig, plugin }, TWO_HOPS)
          await chat.send('Hello')
          assert.deepEqual(toolsShown(chat), [])
          assert.match(await status(chat), /update the Code Intelligence plugin/)
        }
      )
    }
  },
  {
    title: 'a workspace the index has no room for is asked about by folder, and says so',
    async run(rig) {
      const { service } = rig.plugin
      const invoke = service.invokeCommand
      const parts = []
      // Only this answer is made up: filling the real 100 MiB takes minutes.
      service.invokeCommand = (...args) => {
        const { name, input } = args[2]
        if (name !== 'refresh_index') {
          return invoke.apply(service, args)
        }
        parts.push(input.within ?? 'all')
        return input.within
          ? invoke.apply(service, args)
          : Promise.resolve({
              ok: true,
              value: { status: 'unavailable', reason: 'quota_exceeded' }
            })
      }
      const chat = await open(rig, SHARED_INTERFACE)
      const [found, contract] = await told(
        chat,
        call(IMPACT, { path: GREETER, symbol: 'greetAll' }),
        call(IMPACT, { contract: { transport: 'electron-ipc', name: 'notes:list' } })
      )
      assert.match(found, /greeter\.ts:9 greetAll/)
      assert.match(
        found,
        /Not in this answer:\n {2}code outside src\/shared, because the index has no room/
      )
      assert.match(contract, /couldn’t be indexed\. Use .* \(quota exceeded\)/)
      assert.deepEqual([parts[0], new Set(parts.slice(1))], ['all', new Set(['src/shared'])])
    }
  },
  {
    title: 'a workspace on another computer says it can’t be indexed here',
    async run(rig) {
      const chat = await open(rig, TWO_TARGETS, { remote: true })
      const [refused] = await told(
        chat,
        call(IMPACT, { path: 'src/disk-store.ts', symbol: 'save' })
      )
      assert.match(refused, /on another computer that this Quirky can’t index/)
      assert.match(refused, ORDINARY)
      assert.ok(existsSync(chat.project))
    }
  }
]

/** The same rig for a host that finds `plugins` installed. */
const withDiscovered = (rig, plugins) => ({
  ...rig,
  plugin: {
    ...rig.plugin,
    service: new Proxy(rig.plugin.service, {
      get(target, key) {
        const value = key === 'getDiscovered' ? () => plugins : target[key]
        return typeof value === 'function' ? value.bind(target) : value
      }
    })
  }
})
