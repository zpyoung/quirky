import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { shippedExtension, loadHost, openHost } from './harness-bridge-host.mjs'
import {
  COMPILE,
  PROJECT_FILES,
  READ_ORDERS,
  replaceInOrders,
  RUN_TESTS
} from './logs-and-edits.mjs'
import { readVersions } from './probe-run.mjs'
import { bytes, cacheBlocks, reusableBytes } from './request-cache.mjs'
import { blocks, call } from './told-tool-calls.mjs'

const RECALL = 'quirky_recall_output'
const digest = (text) => createHash('sha256').update(text).digest('hex')
const textOf = ({ content }) =>
  typeof content === 'string' ? content : content.map(({ text }) => text).join('')

/** The calls of a request with what each was answered, oldest first. */
function answeredCalls(body) {
  const all = blocks(body)
  const answers = new Map(
    all.flatMap((block) => (block.type === 'tool_result' ? [[block.tool_use_id, block]] : []))
  )
  return all.flatMap(({ type, id, name, input }) =>
    type === 'tool_use' ? [{ name, input, text: textOf(answers.get(id)) }] : []
  )
}
const lastSaid = (body) => blocks(body).findLast(({ type }) => type === 'text').text
const makes = (...toolCalls) => ({ toolCalls })

const LEFT_OUT = 'compiled module 300 of 600 in 30 ms'

/**
 * Work whose next step depends on what the request shows. Each stand-in reads nothing else, so
 * evidence that is missing makes it take more steps or end wrong.
 */
const REPLAYS = [
  {
    name: 'a long successful build, then five questions',
    prompts: ['build', ...Array.from({ length: 5 }, (_, at) => `question ${at + 1}`)],
    reply(body) {
      const [build] = answeredCalls(body)
      if (!build) {
        return makes(RUN_TESTS)
      }
      const passed = !/Command exited with code|: error /.test(build.text)
      return { text: passed && build.text.includes('module 600 of 600') ? 'it passed' : 'unknown' }
    },
    finished: ({ answers }) => answers.every((answer) => answer === 'it passed')
  },
  {
    name: 'a long successful build, then a question about a line in its middle',
    prompts: ['build', 'how long did module 300 take?', 'thanks', 'and the build?'],
    reply(body) {
      const calls = answeredCalls(body)
      if (calls.length === 0) {
        return makes(RUN_TESTS)
      }
      if (!lastSaid(body).startsWith('how long')) {
        return { text: 'it passed' }
      }
      const line = calls.flatMap(({ text }) => text.split('\n')).find((one) => one === LEFT_OUT)
      const operation = /operation "([a-f0-9]+)"/.exec(calls[0].text)?.[1]
      return line || !operation
        ? { text: line ?? 'unknown' }
        : makes(call(RECALL, { operation, from: 295, to: 305 }))
    },
    finished: ({ answers }) => answers[1] === LEFT_OUT
  },
  {
    name: 'a long failed build, fixed one error at a time, then five questions',
    prompts: ['make it build', ...Array.from({ length: 5 }, (_, at) => `question ${at + 1}`)],
    reply(body) {
      const last = answeredCalls(body).at(-1)
      if (!last || last.name === 'edit') {
        return makes(COMPILE)
      }
      if (last.name === 'read') {
        const [line] = last.text.split('\n')
        return makes(replaceInOrders(line, line.replace(/'(\d+)'/, '$1')))
      }
      const place = /^(\S+)\((\d+),\d+\): error/m.exec(last.text)
      if (/exited with code 2/.test(last.text) && place) {
        return makes(call('read', { path: place[1], offset: Number(place[2]), limit: 1 }))
      }
      return { text: /exited with code/.test(last.text) ? 'unknown' : 'it builds' }
    },
    finished({ answers, project }) {
      execFileSync(path.join(project, 'bin/tsc'), { cwd: project, stdio: 'ignore' })
      return answers.every((answer) => answer === 'it builds')
    }
  },
  {
    name: 'eight edits of one file, read again after each, then five questions',
    prompts: ['change eight lines', ...Array.from({ length: 5 }, (_, at) => `question ${at + 1}`)],
    reply(body) {
      const calls = answeredCalls(body)
      if (calls.at(-1)?.name !== 'read') {
        return makes(READ_ORDERS)
      }
      // The newest text of the file is all it goes by.
      const lines = calls.at(-1).text.split('\n')
      const next = lines.findIndex((line, at) => at % 20 === 5 && line.endsWith('// first'))
      return next === -1
        ? { text: `${lines.filter((line) => line.endsWith('// changed')).length} changed` }
        : makes(replaceInOrders(lines[next], lines[next].replace('// first', '// changed')))
    },
    finished: ({ answers, project }) =>
      answers.every((answer) => answer === '8 changed') &&
      readFileSync(path.join(project, 'src/orders.ts'), 'utf8').split('// changed').length === 9
  }
]

/** The bytes two requests have in common from the start, which is all a cache without marks needs. */
function commonBytes(previous, next) {
  const later = cacheBlocks(next)
  const blocksBefore = cacheBlocks(previous)
  const changedAt = blocksBefore.findIndex(({ text }, at) => later[at]?.text !== text)
  return blocksBefore
    .slice(0, changedAt === -1 ? undefined : changedAt)
    .reduce((total, { text }) => total + Buffer.byteLength(text), 0)
}

/** What a cached byte costs beside one sent plainly, as providers with cache marks commonly charge. */
const CACHE_WRITE = 1.25
const CACHE_READ = 0.1

function measured(bodies) {
  const sum = (count) => bodies.reduce((total, body, index) => total + count(body, index), 0)
  const best = (count) =>
    sum((body, index) => Math.max(0, ...bodies.slice(0, index).map((one) => count(one, body))))
  const cacheable = sum((body) =>
    cacheBlocks(body).reduce((total, { text }) => total + Buffer.byteLength(text), 0)
  )
  const reusable = best(reusableBytes)
  return {
    requests: bodies.length,
    firstRequestBytes: bytes(bodies[0]),
    lastRequestBytes: bytes(bodies.at(-1)),
    allRequestBytes: sum(bytes),
    reusableBytes: reusable,
    newBytes: cacheable - reusable,
    newBytesWithoutMarks: cacheable - best(commonBytes),
    weightedBytes: Math.round((cacheable - reusable) * CACHE_WRITE + reusable * CACHE_READ)
  }
}

/** Holds what was read back to what Pi itself saved of that version of the output. */
function recalledAsRecorded(bodies, saved) {
  const answers = answeredCalls(bodies.at(-1)).filter(({ name }) => name === RECALL)
  for (const { text } of answers) {
    const [, from, to, revision] =
      /^Lines (\d+)-(\d+) of \d+ from operation .*revision ([a-f0-9]{12})/.exec(text)
    const original = saved.find((one) => digest(one).startsWith(revision))
    const lines = original.split('\n').slice(from - 1, to)
    assert.equal(
      text
        .split('\n')
        .slice(2, 2 + lines.length)
        .join('\n'),
      lines.join('\n')
    )
  }
  return answers.length
}

/** Pi's own record of every tool result, which no request changes. */
const savedResults = (chat) =>
  Object.values(JSON.parse(chat.savedSessions()))
    .flatMap((file) => file.trim().split('\n'))
    .map((line) => JSON.parse(line).message)
    .filter((message) => message?.role === 'toolResult')
    .map(textOf)

/** Runs one replay in a chat of its own. */
async function runReplay(host, { command, extension, withModule, replay }) {
  const chat = await openHost(host, {
    command,
    extension,
    files: PROJECT_FILES,
    reply: ({ body }) => replay.reply(body)
  })
  try {
    if (withModule) {
      await chat.decide('extension', { modules: ['shorter-output'], allowUntested: true })
    }
    await chat.start()
    const answers = []
    for (const prompt of replay.prompts) {
      await chat.send(prompt)
      answers.push(await chat.reply())
    }
    const saved = savedResults(chat)
    assert.ok(!saved.some((text) => /^\[(?:Shortened|Left out): /.test(text)))
    // The chat's own folder has a random name, which would make two runs differ.
    const own = path.resolve(chat.extensionFile, '../../..')
    const bodies = chat
      .requests()
      .map((body) => JSON.parse(JSON.stringify(body).replaceAll(own, '/chat')))
    return {
      ...measured(bodies),
      finished: replay.finished({ answers, project: chat.project }),
      readBack: recalledAsRecorded(bodies, saved)
    }
  } finally {
    await chat.close()
  }
}

async function measureShorterOutput(command) {
  const folder = mkdtempSync(path.join(tmpdir(), 'quirky-shorter-measure-'))
  try {
    const host = await loadHost(folder)
    const extension = await shippedExtension(host)
    const replays = []
    for (const replay of REPLAYS) {
      const run = (withModule) => runReplay(host, { command, extension, withModule, replay })
      replays.push({ replay: replay.name, whole: await run(false), shorter: await run(true) })
    }
    const { piBoltVersion, piVersion, platform } = await readVersions(command)
    return {
      piBoltVersion,
      piVersion,
      platform,
      model: 'stand-in',
      weights: { cacheWrite: CACHE_WRITE, cacheRead: CACHE_READ },
      notMeasured: [
        'whether a real model finishes a task as well from shorter output',
        'how often a real model reads an original back, or runs a command again',
        'tokens and cache reads as a provider bills them'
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
  for (const { replay, whole, shorter } of replays) {
    console.log(
      [
        replay,
        `requests ${whole.requests} → ${shorter.requests}, read back ${shorter.readBack}`,
        `finished ${whole.finished} → ${shorter.finished}`,
        `first request ${change(whole.firstRequestBytes, shorter.firstRequestBytes)} bytes`,
        `last request ${change(whole.lastRequestBytes, shorter.lastRequestBytes)}`,
        `all requests ${change(whole.allRequestBytes, shorter.allRequestBytes)}`,
        `not reusable ${change(whole.newBytes, shorter.newBytes)}`,
        `not reusable without cache marks ${change(whole.newBytesWithoutMarks, shorter.newBytesWithoutMarks)}`,
        `weighted by what a cache costs ${change(whole.weightedBytes, shorter.weightedBytes)}`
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
    console.error('Usage: measure-shorter-output.mjs <pi-bolt program> [--save <folder>]')
    process.exit(2)
  }
  const measurements = await measureShorterOutput(path.resolve(positionals[0]))
  printMeasurements(measurements)
  if (values.save) {
    const { piBoltVersion, platform } = measurements
    const file = path.join(path.resolve(values.save), `${piBoltVersion}-${platform}.json`)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, `${JSON.stringify(measurements, null, 2)}\n`)
  }
  const isWorse = measurements.replays.some(
    ({ whole, shorter }) =>
      !whole.finished ||
      !shorter.finished ||
      shorter.allRequestBytes >= whole.allRequestBytes ||
      shorter.weightedBytes >= whole.weightedBytes
  )
  process.exitCode = isWorse ? 1 : 0
}
