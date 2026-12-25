import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { loadHost, openHost, shippedExtension } from './harness-bridge-host.mjs'
import {
  GREETING_FILES,
  NOTE_FILES,
  SHARED_INTERFACE,
  TWO_HOPS
} from './impact-fixture-projects.mjs'
import { readVersions } from './probe-run.mjs'
import { bytes } from './request-cache.mjs'
import { packCodeIntelligence, withCodeIntelligence } from './running-code-intelligence.mjs'
import { withLanguageServers } from './shared-language-servers.mjs'
import { blocks, call } from './told-tool-calls.mjs'

/** The rule the extension itself estimates with. */
const CHARACTERS_PER_TOKEN = 4
const SOURCE = path.resolve(import.meta.dirname, '../../../plugins/code-intelligence/src')
const SCRIPT_FILE = /\.[cm]?[jt]sx?$/
const PAGES = 20

/** Not the whole plugin: a chat takes 128 calls at once, and the scan reads each file with one. */
const readSource = () =>
  Object.fromEntries(
    ['extraction', 'flow', 'refresh', 'resolution', 'store']
      .flatMap((folder) =>
        readdirSync(path.join(SOURCE, folder), { recursive: true, withFileTypes: true })
      )
      .filter((entry) => entry.isFile() && SCRIPT_FILE.test(entry.name))
      .map((entry) => path.join(entry.parentPath, entry.name))
      .toSorted()
      .map((file) => [`src/${path.relative(SOURCE, file)}`, readFileSync(file, 'utf8')])
  )
const edit = (file, oldText, newText) => call('edit', { path: file, edits: [{ oldText, newText }] })

/** Each names what an answer has to say, and a file that has no business in it. */
const REPLAYS = [
  {
    name: 'a new parameter in an interface that three surfaces share',
    files: () => SHARED_INTERFACE,
    edits: [
      edit(GREETING_FILES.greeter, ' greet(name: string)', ' greet(name: string, tongue: string)')
    ],
    question: call('quirky_change_impact', {}),
    leadsTo: [
      GREETING_FILES.desktop,
      GREETING_FILES.desktopTest,
      GREETING_FILES.runtime,
      'mobile/src/phone-greeter.ts',
      'mobile/src/phone-greeter.test.ts'
    ],
    staysOut: GREETING_FILES.clockTest
  },
  {
    name: 'a call that ends two steps away behind a channel',
    files: () => TWO_HOPS,
    edits: [],
    question: call('quirky_trace_flow', {
      path: NOTE_FILES.window,
      symbol: 'showNotes'
    }),
    leadsTo: [NOTE_FILES.handler, NOTE_FILES.store]
  },
  {
    name: 'a new parameter in a function of the Code Intelligence plugin’s own indexing and flow source',
    files: readSource,
    edits: [
      edit(
        'src/flow/consumer-surface.ts',
        'surfaceOf(path: string, plugin: string | null)',
        'surfaceOf(path: string, plugin: string | null, root: string)'
      )
    ],
    question: call('quirky_change_impact', {}),
    leadsTo: [
      'src/flow/indexed-modules.ts',
      'src/flow/flow-edge.ts',
      'src/flow/upstream-edges.ts',
      'where inferred steps lead to'
    ],
    staysOut: 'src/extraction/handoff-recorder.test.ts'
  }
]

const textOf = ({ content }) =>
  typeof content === 'string' ? content : content.map(({ text }) => text).join('')
const resultsIn = (body) =>
  blocks(body).flatMap((block) => (block.type === 'tool_result' ? [textOf(block)] : []))

/** Reads every source file whole, all in one step. */
const scan = (files) => (body) =>
  resultsIn(body).length === 0
    ? { toolCalls: Object.keys(files).map((file) => call('read', { path: file })) }
    : { text: 'done' }

/** Asks once, then for every further page. */
const askImpact = (question) => (body) => {
  const last = resultsIn(body).at(-1)
  const cursor = /cursor "([^"]+)"/.exec(last)?.[1]
  const pages = blocks(body).filter(({ type, input }) => type === 'tool_use' && input.cursor)
  return cursor && pages.length < PAGES
    ? { toolCalls: [{ ...question, input: { cursor } }] }
    : { text: 'done' }
}

/** One chat that makes the edits, and then finds out what they affect in one way. */
async function runReplay(rig, { files, edits, question }, isScan) {
  const { host, command, extension, plugin } = rig
  const isAsked = 'What depends on this?'
  const replies = isScan ? scan(files) : askImpact(question)
  const chat = await openHost(host, {
    command,
    extension,
    files,
    contextWindow: 1_000_000,
    capabilities: host.pluginHarnessSources(plugin.service),
    reply({ body }) {
      const all = blocks(body)
      const at = all.findIndex(({ type, text }) => type === 'text' && text === isAsked)
      if (at === -1) {
        const done = resultsIn(body).length
        return edits[done] ? { toolCalls: [edits[done]] } : { text: 'done' }
      }
      const since = { messages: [{ content: all.slice(at) }] }
      return !isScan && resultsIn(since).length === 0 ? { toolCalls: [question] } : replies(since)
    }
  })
  try {
    plugin.place('folder', chat.project)
    if (!isScan) {
      await chat.decide('extension', { modules: ['change-impact'], allowUntested: true })
    }
    await chat.start()
    await chat.send('Make the change.')
    const before = chat.requests().length
    await chat.send(isAsked)
    const [first, last] = [chat.requests()[before], chat.requests().at(-1)]
    const answers = resultsIn(last).slice(edits.length)
    const characters = answers.reduce((sum, text) => sum + text.length, 0)
    return {
      answers,
      measured: {
        requests: chat.requests().length - before,
        toolDefinitionBytes: bytes(first.tools),
        answerBytes: answers.reduce((sum, text) => sum + Buffer.byteLength(text), 0),
        estimatedAnswerTokens: Math.ceil(characters / CHARACTERS_PER_TOKEN),
        lastRequestBytes: bytes(last)
      }
    }
  } finally {
    await chat.close()
  }
}

async function measureReplay(rig, replay) {
  const files = replay.files()
  const names = Object.keys(files).filter((name) => SCRIPT_FILE.test(name))
  const source = Object.fromEntries(names.map((name) => [name, files[name]]))
  const given = { ...replay, files }
  const scanned = await runReplay(rig, { ...given, files: source }, true)
  const asked = await runReplay(rig, given, false)
  const { leadsTo, staysOut } = replay
  const answer = asked.answers.join('\n')
  return {
    replay: replay.name,
    source: {
      files: names.length,
      bytes: names.reduce((sum, name) => sum + Buffer.byteLength(files[name]), 0)
    },
    scan: {
      ...scanned.measured,
      finished:
        scanned.answers.length === names.length &&
        !scanned.answers.some((text) => /\[Showing lines|\[Truncated/i.test(text))
    },
    impact: {
      ...asked.measured,
      finished:
        leadsTo.every((file) => answer.includes(file)) &&
        !(staysOut && answer.includes(staysOut)) &&
        !/cursor "/.test(asked.answers.at(-1))
    }
  }
}

async function measureChangeImpact(command) {
  const folder = mkdtempSync(path.join(tmpdir(), 'quirky-impact-measure-'))
  try {
    const host = await loadHost(folder)
    const extension = await shippedExtension(host)
    const release = await packCodeIntelligence(host, folder)
    const replays = []
    await withLanguageServers(host, ({ servers }) =>
      withCodeIntelligence(
        host,
        release,
        async (plugin) => {
          for (const replay of REPLAYS) {
            replays.push(await measureReplay({ host, command, extension, plugin }, replay))
          }
        },
        { languageServers: servers }
      )
    )
    const { piBoltVersion, piVersion, platform } = await readVersions(command)
    return {
      piBoltVersion,
      piVersion,
      platform,
      model: 'stand-in',
      charactersPerToken: CHARACTERS_PER_TOKEN,
      notMeasured: [
        'whether a real model decides as well from the answer as from the source',
        'a search by name, which takes less than reading everything and misses what no name says',
        'tokens as a provider counts them'
      ],
      replays
    }
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

const change = (before, after) =>
  `${before} → ${after} (${Math.round((after / before - 1) * 100)}%)`

function printMeasurements({ replays, notMeasured }) {
  for (const { replay, source, scan: scanned, impact } of replays) {
    console.log(
      [
        `${replay}: ${source.files} files, ${source.bytes} bytes`,
        `finished ${scanned.finished} → ${impact.finished}, requests ${scanned.requests} → ${impact.requests}`,
        `answers ${change(scanned.answerBytes, impact.answerBytes)} bytes`,
        `about ${change(scanned.estimatedAnswerTokens, impact.estimatedAnswerTokens)} tokens`,
        `tool definitions ${change(scanned.toolDefinitionBytes, impact.toolDefinitionBytes)} bytes`,
        `last request ${change(scanned.lastRequestBytes, impact.lastRequestBytes)} bytes`
      ].join('\n    ')
    )
  }
  console.log(`\nNot measured with a stand-in model: ${notMeasured.join('; ')}.`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { save: { type: 'string' } }
  })
  if (!positionals[0]) {
    console.error('Usage: measure-change-impact.mjs <pi-bolt program> [--save <folder>]')
    process.exit(2)
  }
  const measurements = await measureChangeImpact(path.resolve(positionals[0]))
  printMeasurements(measurements)
  if (values.save) {
    const { piBoltVersion, platform } = measurements
    const file = path.join(path.resolve(values.save), `${piBoltVersion}-${platform}.json`)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, `${JSON.stringify(measurements, null, 2)}\n`)
  }
  // A handful of small files can take less to read than to ask about, so only real source has to win.
  const { scan: whole, impact } = measurements.replays.at(-1)
  const isWorse =
    measurements.replays.some((one) => !one.scan.finished || !one.impact.finished) ||
    impact.lastRequestBytes >= whole.lastRequestBytes
  process.exitCode = isWorse ? 1 : 0
}
