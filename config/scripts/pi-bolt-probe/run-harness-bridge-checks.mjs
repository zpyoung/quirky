import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { buildExtension, eventually, loadHost, openHost } from './harness-bridge-host.mjs'

// Allowed throughout, so the cases also run on a platform with no committed report.
const ON = { modules: ['run-summary'], allowUntested: true }
const SUMMARY = 'status:quirky:run-summary'
const UNTESTED_VERSION = '1.99.0'

/** One tool call, then an answer, for each message. */
function reply({ body }) {
  return JSON.stringify(body.messages.at(-1).content).includes('"tool_result"')
    ? { text: 'answered' }
    : { toolCalls: [{ name: 'bash', input: { command: 'true' } }] }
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
const SENDS_EVERYTHING_TWICE = `
import { Socket } from 'node:net'
import extension from './pi-bolt'
const write = Socket.prototype.write
Socket.prototype.write = function (chunk, ...rest) {
  if (/^{"type":"(event|reply)"/.test(String(chunk))) {
    write.call(this, chunk)
  }
  return write.call(this, chunk, ...rest)
}
export default (pi) => {
  extension(pi)
  pi.registerCommand('show-again', { description: '', handler: async (_args, ctx) => {
    for (let time = 0; time < 5; time += 1) {
      ctx.ui.setStatus('quirky:run-summary', 'shown again')
    }
  } })
}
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

const summaryShows = (chat, text) =>
  eventually(`"${text}"`, async () => (await chat.agentData(SUMMARY))?.head === text)
const noteSays = (chat, pattern) =>
  eventually(`a note like ${pattern}`, async () =>
    (await chat.statusRows()).find((text) => pattern.test(text))
  )
const lastLaunchLoads = (chat) => chat.launches().at(-1).includes('/harness-extensions/')

async function stillAnswers(chat) {
  await chat.send('Is the chat still working?')
  assert.equal(await chat.reply(), 'answered')
}

const cases = [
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
    title: 'doubled messages and repeated view updates change nothing twice',
    extension: () => buildExtension(SENDS_EVERYTHING_TWICE),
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
      await chat.stop()
      await chat.decide('extension', ON)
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
  }
]

/** Runs every case on the real program with a stand-in model, one chat each. */
async function runHarnessBridgeChecks(command, print = console.log) {
  const folder = mkdtempSync(path.join(tmpdir(), 'quirky-bridge-host-'))
  let failures = 0
  try {
    const host = await loadHost(folder)
    const shipped = await buildExtension()
    for (const { title, run, reportedVersion, extension: other } of cases) {
      const extension = other ? await other() : shipped
      const chat = await openHost(host, { command, extension, reply, reportedVersion })
      try {
        await run(chat, { extension })
        print(`✓ ${title}`)
      } catch (error) {
        failures += 1
        print(
          `✗ ${title}\n    ${error.message}\n    ${[...chat.log, ...(await chat.statusRows())].join('\n    ')}`
        )
      } finally {
        await chat.close()
      }
    }
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
  return failures === 0 ? 0 : 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [command] = process.argv.slice(2)
  if (!command) {
    console.error('Usage: run-harness-bridge-checks.mjs <pi-bolt program>')
    process.exit(2)
  }
  process.exitCode = await runHarnessBridgeChecks(path.resolve(command))
}
