import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  buildExtension,
  eventually,
  loadHost,
  loadReleasedQuirky,
  openHost,
  packPiBolt
} from './harness-bridge-host.mjs'
import { checkCorrectionCases } from './check-correction-cases.mjs'
import { checkPlanCases, FILES } from './check-plan-cases.mjs'
import { readExpectedResults } from './expected-results.mjs'
import { pinnedContextCases } from './pinned-context-checks.mjs'
import { codingReportCases } from './coding-report-checks.mjs'
import { presentReportCases } from './present-report-checks.mjs'
import { readVersions } from './probe-run.mjs'

// Allowed throughout, so modules that only read also run on a build with no committed report.
const ON = { modules: ['run-summary'], allowUntested: true }
const ALL_MODULES = [
  'run-summary',
  'check-plan',
  'check-correction',
  'trajectory',
  'pinned-context',
  'tool-selection',
  'present',
  'shorter-output'
]
const RECALL = 'quirky_recall_output'
const SUMMARY = 'status:quirky:run-summary'
const UNTESTED_VERSION = '1.99.0'

function toolCallsIn(text) {
  return /^[{[]/.test(text)
    ? [JSON.parse(text)].flat()
    : [{ name: 'bash', input: { command: 'true' } }]
}

/** The tool calls a message spells out as JSON, or a bare one, then an answer that repeats it. */
function reply({ body }) {
  const said = body.messages.flatMap(({ role, content }) =>
    role === 'user'
      ? typeof content === 'string'
        ? [{ type: 'text', text: content }]
        : content
      : []
  )
  return said.at(-1).type === 'tool_result'
    ? { text: `answered: ${said.findLast(({ type }) => type === 'text').text}` }
    : { toolCalls: toolCallsIn(said.at(-1).text) }
}

const SPEAKS_ANOTHER_VERSION = `
import { connect } from 'node:net'
export default (pi) => {
  pi.on('session_start', (_event, ctx) => {
    const socket = connect(process.env.QUIRKY_HARNESS_BRIDGE)
    socket.on('error', () => {})
    socket.write(JSON.stringify({
      type: 'hello', versions: [99], modules: ['run-summary'], reason: 'startup',
      sessionFile: ctx.sessionManager.getSessionFile()
    }) + '\\n')
  })
}
`
const PASSES_EVERYTHING_TWICE = `
import { appendFileSync } from 'node:fs'
import { Socket } from 'node:net'
import { harnessExtension } from '@quirky/plugin-sdk/harness-bridge'
import { runSummary } from './run-summary'
const note = (name) => appendFileSync(process.env.PI_CODING_AGENT_DIR + '/' + name, '.')
const { on, write } = Socket.prototype
Socket.prototype.on = function (name, listener) {
  return on.call(this, name, name !== 'data' ? listener : (chunk) => {
    if (String(chunk).includes('"type":"command"')) {
      note('commands-doubled')
      listener(chunk)
    }
    listener(chunk)
  })
}
Socket.prototype.write = function (chunk, ...rest) {
  if (/^{"type":"(event|reply)"/.test(String(chunk))) {
    write.call(this, chunk)
  }
  return write.call(this, chunk, ...rest)
}
const extension = harnessExtension([{
  ...runSummary,
  start: (bridge) => runSummary.start({
    ...bridge,
    onCommand: (name, run) => bridge.onCommand(name, (params) => {
      note('commands-done')
      return run(params)
    })
  })
}])
export default (pi) => {
  extension(pi)
  pi.registerCommand('show-again', { description: '', handler: async (_args, ctx) => {
    for (let time = 0; time < 5; time += 1) {
      ctx.ui.setStatus('quirky:run-summary', 'shown again')
    }
  } })
}
`
/** What a lost answer leads to: the same message at once, and again after Quirky answered it. */
const SENDS_AGAIN = `
import { appendFileSync } from 'node:fs'
import { Socket } from 'node:net'
import extension from './pi-bolt'
const { write } = Socket.prototype
Socket.prototype.write = function (chunk, ...rest) {
  const [, module] = /^{"type":"(?:request|event)".*?"module":"([^"]+)"/.exec(String(chunk)) ?? []
  if (module) {
    write.call(this, chunk)
    setTimeout(() => this.writable && write.call(this, chunk), 200)
    appendFileSync(process.env.PI_CODING_AGENT_DIR + '/sent-again', module + ' ')
  }
  return write.call(this, chunk, ...rest)
}
export default extension
`
const STAYS_SILENT_ON_REQUEST = `
import { existsSync } from 'node:fs'
import { harnessExtension } from '@quirky/plugin-sdk/harness-bridge'
import { runSummary } from './run-summary'
export default harnessExtension([{
  ...runSummary,
  start: (bridge) => runSummary.start({
    ...bridge,
    onCommand: (name, run) => bridge.onCommand(name, (params) =>
      existsSync(process.env.PI_CODING_AGENT_DIR + '/stay-silent') ? new Promise(() => {}) : run(params))
  })
}])
`
const ASKS_AND_REPORTS_BADLY = `
import { harnessExtension } from '@quirky/plugin-sdk/harness-bridge'
let quirky
const extension = harnessExtension([{
  id: 'run-summary',
  start: (bridge) => {
    quirky = bridge
    bridge.onConnected(() => bridge.showStatus('connected'))
  }
}])
export default (pi) => {
  extension(pi)
  const answers = (command, ask) => pi.registerCommand(command, {
    description: '',
    handler: async (_args, ctx) => ctx.ui.setStatus(command, await ask().then(() => 'answered', ({ code }) => code))
  })
  answers('ask-totals', () => quirky.request('totals', {}))
  answers('ask-nonsense', () => quirky.request('nonsense', {}))
  answers('ask-too-long', () => quirky.request('totals', {}, { timeoutMs: 60_000 }))
  pi.registerCommand('report-nonsense', {
    description: '',
    handler: async () => quirky.report('run-finished', { toolCalls: -1 })
  })
}
`

const summaryShows = (chat, text) =>
  eventually(`"${text}"`, async () => (await chat.agentData(SUMMARY))?.head === text)
const noteSays = (chat, pattern) =>
  eventually(`a note like ${pattern}`, async () =>
    (await chat.statusRows()).find((text) => pattern.test(text))
  )
/** The rows about modules say `text` and nothing else, and the totals are gone from the strip. */
async function modulesAreOff(chat) {
  await eventually('the chat to say the modules are off', async () => {
    const rows = await chat.statusRows()
    return rows.join() === 'Pi-Bolt modules are off.' && !(await chat.agentData(SUMMARY))
  })
}
const lastLaunchLoads = (chat) => chat.launches().at(-1).includes('/harness-extensions/')

let asked = 0
async function stillAnswers(chat) {
  asked += 1
  const question = `Is the chat still working? (${asked})`
  await chat.send(question)
  assert.equal(await chat.reply(), `answered: ${question}`)
}

const FINDER = 'quirky_find_tools'
const PI_TOOLS = ['read', 'bash', 'edit', 'write', 'grep', 'find']
const TOGETHER_REPORT = {
  title: 'Retries',
  summary: 'Retries now stop.',
  sections: [{ status: [{ label: 'Retry', state: 'ok' }] }]
}

const everyModuleTogether = (title, options) => ({
  ...options,
  title,
  chat: { files: FILES },
  async run(chat) {
    const strip = async () =>
      Object.fromEntries(
        await Promise.all(
          ALL_MODULES.map(async (id) => [id, (await chat.agentData(`status:quirky:${id}`))?.head])
        )
      )
    const stripShows = (what, expected) =>
      eventually(`the strip to show ${what}`, async () => {
        const lines = await strip()
        return ALL_MODULES.every((id) =>
          expected[id] ? lines[id]?.startsWith(expected[id]) : lines[id] === undefined
        )
      })
    const editing = (content) => ({
      name: 'write',
      input: { path: 'src/retry.js', content: `${content}\n` }
    })
    const edit = (content) => chat.send(JSON.stringify(editing(content)))
    const pinsSent = () =>
      JSON.stringify(chat.requests().at(-1)).split('pin: with others').length - 1
    const sends = async (tools, pins) => {
      await stillAnswers(chat)
      const sent = chat
        .requests()
        .at(-1)
        .tools.map(({ name }) => name)
      assert.deepEqual(sent.toSorted(), tools.toSorted())
      assert.equal(pinsSent(), pins)
    }
    const chooses = (args, answer) =>
      chat.send(`/quirky-tools ${args}`, async () =>
        answer.test((await chat.agentData('notice:latest'))?.head ?? '')
      )
    const reports = async () =>
      (await chat.rows()).flatMap(({ body }) => (body.kind === 'visual' ? [body.title] : []))
    const lines = {
      'check-plan': 'Checks: 0 of 2 passed',
      trajectory: 'Activity trace: Quirky isn’t collecting',
      'tool-selection': 'Tools for: explore'
    }
    const narrowed = ['read', 'grep', 'find', FINDER]

    await chat.decide('extension', { modules: ALL_MODULES, allowUntested: true })
    await chat.start()
    const pin = { kind: 'pin', id: 'pin-1', text: 'pin: with others', scope: 'chat' }
    const pinned = chat.change({ ...pin, section: 'working', required: false })
    assert.equal(pinned.ok, true)
    await sends([...PI_TOOLS, 'present', RECALL], 1)
    await chooses('explore', /Tools for: explore\. Held back: bash, edit, write\./)
    await chooses('pin present', /present is one of Quirky’s own tools/)
    const presenting = { name: 'present', input: TOGETHER_REPORT }
    await chat.send(JSON.stringify([editing('one'), presenting]))
    await stripShows('a line for each module that has one', {
      ...lines,
      'run-summary': '2 runs · 3 tool calls'
    })
    assert.deepEqual(await reports(), ['Retries'])
    await sends([...narrowed, 'present', RECALL], 1)
    await chat.send(JSON.stringify({ name: FINDER, input: { query: 'edit a file' } }))
    await sends([...narrowed, 'edit', 'present', RECALL], 1)

    await chat.stop()
    await chat.start()
    await sends([...narrowed, 'present', RECALL], 1)
    await chat.send(JSON.stringify(presenting))
    assert.deepEqual(await reports(), ['Retries', 'Retries'])

    await chat.decide('extension', { modules: ['run-summary', 'pinned-context', 'present'] })
    await edit('two')
    await stripShows('only the modules that are on', { 'run-summary': '8 runs · 9 tool calls' })
    await sends([...PI_TOOLS, 'present'], 1)

    await chat.decide('extension', { modules: ['check-plan', 'trajectory', 'tool-selection'] })
    await edit('three')
    await stripShows('the modules that came back', lines)
    await sends(narrowed, 0)

    await chat.decide('extension', {}, 'decline')
    await edit('four')
    await stripShows('nothing', {})
    await sends(PI_TOOLS, 0)
    if (options) {
      const sentAgain = new Set(chat.readAgentFile('sent-again').trim().split(' '))
      assert.deepEqual([...sentAgain].toSorted(), ALL_MODULES.toSorted())
    }
  }
})

const cases = [
  ...checkPlanCases,
  {
    title: 'the module reports each run, and its totals outlast the process',
    async run(chat) {
      await chat.decide('extension', ON)
      await chat.start()
      assert.ok(lastLaunchLoads(chat))
      await chat.send('one')
      await summaryShows(chat, '1 run · 1 tool call')
      await chat.stop()
      await chat.start()
      await chat.send('two')
      await summaryShows(chat, '2 runs · 2 tool calls')
      const events = chat.storedEvents()
      assert.equal(events.length, 2)
      assert.ok(events.every((event) => event.turn_id))
      assert.notEqual(events[0].turn_id, events[1].turn_id)
      // Nothing here approved the plugin's chat view, and the user's own extension ran all along.
      assert.equal((await chat.agentData('status:mine')).head, 'own extension running')
      assert.ok(chat.ownFilesUnchanged())
    }
  },
  {
    title: 'a reload keeps the approved code, the run count and the totals',
    async run(chat) {
      await chat.decide('extension', ON)
      await chat.start()
      await chat.send('one')
      await summaryShows(chat, '1 run · 1 tool call')
      writeFileSync(chat.extensionFile, 'throw new Error("a build nobody approved")')
      await chat.send('/load-again', () =>
        chat.log.some((line) => line.includes('loaded the harness extension again'))
      )
      await chat.send('two')
      await summaryShows(chat, '2 runs · 2 tool calls')
      const events = chat.storedEvents()
      assert.equal(new Set(events.map((event) => event.turn_id)).size, 2)
    }
  },
  {
    title: 'an extension that moved to another session is refused, and the chat goes on',
    async run(chat) {
      await chat.decide('extension', ON)
      await chat.start()
      await chat.send('/new-session', () => noteSays(chat, /answered for a different chat/))
      await stillAnswers(chat)
      assert.equal(chat.storedEvents().length, 0)
    }
  },
  {
    title: 'nothing is loaded until a module is on, and turning it off stops it at once',
    async run(chat) {
      await chat.start()
      assert.ok(!lastLaunchLoads(chat))
      await stillAnswers(chat)
      await chat.stop()
      await chat.decide('extension', ON)
      await chat.start()
      assert.ok(lastLaunchLoads(chat))
      await chat.send('counted')
      await summaryShows(chat, '1 run · 1 tool call')
      await chat.decide('extension', {}, 'decline')
      await stillAnswers(chat)
      assert.equal(chat.storedEvents().length, 1)
      await chat.stop()
      await chat.start()
      assert.ok(!lastLaunchLoads(chat))
      await stillAnswers(chat)
      assert.equal(chat.storedEvents().length, 1)
    }
  },
  {
    title: 'a running chat takes a module up again, and never says one is on that is off',
    reportedVersion: UNTESTED_VERSION,
    async run(chat) {
      await chat.decide('extension', ON)
      await chat.start()
      await noteSays(chat, /^Run summary is on, but/)
      await chat.send('one')
      await summaryShows(chat, '1 run · 1 tool call')
      await chat.decide('extension', {}, 'decline')
      await modulesAreOff(chat)
      await stillAnswers(chat)
      assert.equal(chat.storedEvents().length, 1)
      await chat.decide('extension', ON)
      await noteSays(chat, /^Run summary is on, but/)
      await chat.send('two')
      await summaryShows(chat, '2 runs · 2 tool calls')
      await chat.stop()
      await chat.decide('extension', {}, 'decline')
      await chat.start()
      assert.ok(!lastLaunchLoads(chat))
      await modulesAreOff(chat)
      await stillAnswers(chat)
      await chat.decide('extension', ON)
      await noteSays(chat, /Your changes apply when this chat next starts/)
    }
  },
  {
    title: 'an extension with no version in common is refused, and the chat goes on',
    extension: () => buildExtension(SPEAKS_ANOTHER_VERSION),
    async run(chat) {
      await chat.decide('extension', ON)
      await chat.start()
      await noteSays(chat, /don’t share a version/)
      await stillAnswers(chat)
      assert.equal(chat.storedEvents().length, 0)
    }
  },
  {
    title: 'messages doubled both ways and repeated status updates change nothing twice',
    extension: () => buildExtension(PASSES_EVERYTHING_TWICE),
    async run(chat) {
      await chat.decide('extension', ON)
      await chat.start()
      await chat.send('one')
      await summaryShows(chat, '1 run · 1 tool call')
      await chat.send('/show-again', async () => {
        return (await chat.agentData(SUMMARY))?.head === 'shown again'
      })
      await chat.send('two')
      await summaryShows(chat, '2 runs · 2 tool calls')
      assert.equal(chat.storedEvents().length, 2)
      assert.equal(chat.commandsIssued().length, 2)
      assert.equal(chat.readAgentFile('commands-doubled'), '..')
      assert.equal(chat.readAgentFile('commands-done'), '..')
    }
  },
  {
    title: 'a message Quirky refuses says why',
    extension: () => buildExtension(ASKS_AND_REPORTS_BADLY),
    async run(chat) {
      const answerTo = async (command, answer) => {
        await chat.send(`/${command}`, async () => {
          return (await chat.agentData(`status:${command}`))?.head === answer
        })
      }
      await chat.decide('extension', ON)
      await chat.start()
      await summaryShows(chat, 'connected')
      await answerTo('ask-totals', 'answered')
      await answerTo('ask-nonsense', 'unknown-message')
      await answerTo('ask-too-long', 'invalid')
      await chat.send('/report-nonsense', async () => {
        const shown = await chat.agentData('status:quirky:refused')
        return shown?.head === 'Quirky refused a report from run-summary: invalid'
      })
      assert.equal(chat.storedEvents().length, 0)
      await chat.decide('extension', {}, 'decline')
      await answerTo('ask-totals', 'module-off')
    }
  },
  {
    title: 'an update nobody confirmed stays visible through a restart until it is confirmed',
    extension: () => buildExtension(STAYS_SILENT_ON_REQUEST),
    async run(chat) {
      await chat.decide('extension', ON)
      chat.writeAgentFile('stay-silent')
      await chat.start()
      await chat.send('one')
      await noteSays(chat, /hasn’t confirmed 1 update/)
      await chat.stop()
      await chat.start()
      await stillAnswers(chat)
      await noteSays(chat, /hasn’t confirmed 2 updates/)
      assert.equal(chat.commandsWaiting().length, 2)
      await chat.stop()
      chat.removeAgentFile('stay-silent')
      await chat.start()
      await noteSays(chat, /confirmed every update/)
      assert.equal(chat.commandsWaiting().length, 0)
      assert.equal(chat.commandsIssued().length, 2)
      assert.equal((await chat.statusRows()).filter((row) => /update/.test(row)).length, 1)
    }
  },
  {
    title: 'an extension Pi cannot load costs the modules, not the chat',
    extension: () => 'throw new Error("broken")',
    async run(chat) {
      await chat.decide('extension', ON)
      await chat.start()
      assert.ok(!lastLaunchLoads(chat))
      await noteSays(chat, /can’t start with/)
      await stillAnswers(chat)
    }
  },
  {
    title: 'changed code waits for a new approval, while a running chat keeps its build',
    async run(chat, { extension }) {
      await chat.decide('extension', ON)
      await chat.start()
      const [first] = chat.launches()
      writeFileSync(chat.extensionFile, `${extension}\n// another build\n`)
      await chat.send('one')
      await summaryShows(chat, '1 run · 1 tool call')
      await chat.stop()
      await chat.start()
      assert.ok(!lastLaunchLoads(chat))
      await noteSays(chat, /changed since you allowed it/)
      await stillAnswers(chat)
      await chat.decide('extension', ON)
      await noteSays(chat, /Your changes apply when this chat next starts/)
      await chat.stop()
      await chat.start()
      assert.ok(lastLaunchLoads(chat))
      const loaded = (line) => /harness-extensions\/(\w+)/.exec(line)[1]
      assert.notEqual(loaded(chat.launches().at(-1)), loaded(first))
    }
  },
  {
    title: 'a version nobody tested runs a module only when allowed to, and says so',
    reportedVersion: UNTESTED_VERSION,
    async run(chat) {
      await chat.decide('extension', { modules: ['run-summary'] })
      await chat.start()
      assert.ok(!lastLaunchLoads(chat))
      await noteSays(chat, /is off because Quirky hasn’t tested Pi-Bolt 1\.99\.0/)
      await stillAnswers(chat)
      await chat.stop()
      await chat.decide('extension', ON)
      await chat.start()
      assert.ok(lastLaunchLoads(chat))
      await noteSays(chat, /is on, but Quirky hasn’t tested Pi-Bolt 1\.99\.0/)
      await chat.send('one')
      await summaryShows(chat, '1 run · 1 tool call')
    }
  },
  {
    title: 'a client of the released Quirky reads every row of a chat with modules',
    reportedVersion: UNTESTED_VERSION,
    async run(chat, { released }) {
      await chat.decide('extension', ON)
      await chat.start()
      await noteSays(chat, /^Run summary is on, but/)
      await chat.send('one')
      await summaryShows(chat, '1 run · 1 tool call')
      const rows = await chat.rows()
      for (const row of rows) {
        const read = released.AgentJournalRenderItemSchema.parse(row)
        assert.deepEqual(
          JSON.parse(JSON.stringify(read.body)),
          JSON.parse(JSON.stringify(row.body))
        )
      }
    }
  },
  {
    title: 'the released Pi-Bolt plugin, which has no extension, chats as it did',
    releasedPlugin: true,
    async run(chat) {
      assert.ok(!(await chat.approvalKinds()).includes('extension'))
      await chat.start()
      assert.ok(!lastLaunchLoads(chat))
      await stillAnswers(chat)
      assert.deepEqual(await chat.statusRows(), [])
    }
  },
  ...pinnedContextCases({ reply, untestedVersion: UNTESTED_VERSION }),
  everyModuleTogether(
    'every module works in one chat, and turning some off leaves the others as they were'
  ),
  everyModuleTogether('no module does a thing twice when each message arrives again', {
    extension: () => buildExtension(SENDS_AGAIN)
  })
]

/** The released Quirky can't read this plugin's manifest, so its engine check has to come first. */
async function checkReleasedHost(host, released, folder) {
  const [year, day, cut] = released.version.split('.').map(Number)
  const next = `${year}.${day}.${cut + 1}`
  const plugin = await packPiBolt(host, next, folder)
  const discover = async ({ discoverPlugins }, hostVersion) => {
    const [found] = await discoverPlugins({
      pluginsDir: path.join(folder, 'none'),
      devPluginPaths: [plugin],
      hostVersion
    })
    return found
  }
  const refused = await discover(released, released.version)
  assert.equal(refused.error, `requires Quirky >=${next} (this is ${released.version})`)
  assert.match((await discover(released, next)).error, /^invalid manifest: .*extension/)
  const accepted = await discover(host, next)
  assert.equal(accepted.error, undefined)
  assert.equal(accepted.pluginKey, 'quirky.pi-bolt')
}

/** Runs every case on the real program with a stand-in model, one chat each. */
async function runHarnessBridgeChecks(command, releasedSource, print = console.log) {
  const folder = mkdtempSync(path.join(tmpdir(), 'quirky-bridge-host-'))
  let failures = 0
  try {
    const host = await loadHost(folder)
    const released = await loadReleasedQuirky(releasedSource, folder)
    const outdated = `Quirky ${released.version} asks for an update instead of failing on the manifest`
    try {
      await checkReleasedHost(host, released, folder)
      print(`✓ ${outdated}`)
    } catch (error) {
      failures += 1
      print(`✗ ${outdated}\n    ${error.message}`)
    }
    const shipped = await buildExtension()
    const versions = await readVersions(command)
    const tested =
      versions !== null &&
      readExpectedResults(path.join(import.meta.dirname, 'results'), versions).recorded !== null
    if (!tested) {
      print(
        '– No report or correction cases: Quirky has no results for this build, so it keeps those modules off'
      )
    }
    for (const { title, run, extension: other, releasedPlugin, chat: own, ...options } of [
      ...cases,
      ...(tested ? [...presentReportCases, ...codingReportCases, ...checkCorrectionCases] : [])
    ]) {
      const extension = other ? await other() : shipped
      const open = (more) =>
        openHost(host, {
          command,
          extension,
          reply,
          ...options,
          ...own,
          ...more,
          ...(releasedPlugin ? { released: released.piBoltManifest } : {})
        })
      const chat = await open()
      const others = []
      const openAnother = async (more) => {
        const another = await open(more)
        others.push(another)
        return another
      }
      try {
        await run(chat, { extension, released, host, openAnother })
        print(`✓ ${title}`)
      } catch (error) {
        failures += 1
        print(
          `✗ ${title}\n    ${error.message}\n    ${[...chat.log, ...(await chat.statusRows())].join('\n    ')}`
        )
      } finally {
        for (const each of [...others, chat]) {
          await each.close()
        }
      }
    }
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
  return failures === 0 ? 0 : 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [command, releasedSource] = process.argv.slice(2)
  if (!command || !releasedSource) {
    console.error(
      'Usage: run-harness-bridge-checks.mjs <pi-bolt program> <source of the last Quirky with no extensions>'
    )
    process.exit(2)
  }
  process.exitCode = await runHarnessBridgeChecks(
    path.resolve(command),
    path.resolve(releasedSource)
  )
}
