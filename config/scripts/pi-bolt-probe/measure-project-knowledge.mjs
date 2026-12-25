import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { loadHost, openHost, shippedExtension } from './harness-bridge-host.mjs'
import { received } from './pinned-context-checks.mjs'
import { readVersions } from './probe-run.mjs'
import { about } from './project-knowledge-request-cases.mjs'
import { CACHE_READ, CACHE_WRITE, measured, reusableBytes } from './request-cache.mjs'
import { ask, call, callsAsTold } from './told-tool-calls.mjs'

const AREAS = Array.from({ length: 12 }, (_, at) => `area${String.fromCharCode(65 + at)}`)
const fileOf = (area) => `src/${area}.ts`
const FILES = Object.fromEntries(
  AREAS.map((area) => [
    fileOf(area),
    Array.from({ length: 80 }, (_, at) => `export const ${area}Setting${at} = ${at}`).join('\n')
  ])
)

/** Each message asks about one area, whose file is read. Every area has one entry of its own. */
const REPLAYS = [
  { name: 'nine messages about one thing', topics: Array(9).fill(AREAS[0]), mostChanges: 0 },
  {
    name: 'nine messages that go round three things',
    topics: Array(3).fill(AREAS.slice(0, 3)).flat(),
    mostChanges: 2
  },
  { name: 'twelve messages, each about something new', topics: AREAS, mostChanges: 11 }
]

/** How often a request can't reuse all a cache kept of the one before it. */
const rereads = (bodies) =>
  bodies.slice(1).filter((body, at) => {
    const before = bodies[at]
    return reusableBytes(before, body) < reusableBytes(before, before)
  }).length

const changes = (values) => values.slice(1).filter((value, at) => value !== values[at]).length

async function runReplay(host, { command, extension, knows, topics }) {
  const chat = await openHost(host, { command, extension, files: FILES, reply: callsAsTold })
  try {
    const modules = ['pinned-context', ...(knows ? ['project-knowledge'] : [])]
    await chat.decide('extension', { modules, allowUntested: true })
    await chat.start()
    for (const area of AREAS) {
      const added = await chat.changeKnowledge(about(area, area))
      assert.ok(added.ok, JSON.stringify(added))
    }
    for (const topic of topics) {
      await ask(chat, call('read', { path: fileOf(topic) }))
      const held = received(chat.requests().at(-1)) ?? ''
      assert.equal(held.includes(`id="kn_about-${topic}"`), knows)
    }
    // The chat's own folder has a random name, which would make two runs differ.
    const own = path.resolve(chat.extensionFile, '../../..')
    const bodies = chat
      .requests()
      .map((body) => JSON.parse(JSON.stringify(body).replaceAll(own, '/chat')))
    return {
      ...measured(bodies),
      rereads: rereads(bodies),
      entriesChanged: changes(bodies.map(received)),
      // Some versions name a module's tool in the system prompt only from the second request on.
      systemPromptChanged: changes(
        bodies.map(({ system }) => system.map(({ text }) => text).join(''))
      )
    }
  } finally {
    await chat.close()
  }
}

async function measureProjectKnowledge(command) {
  const folder = mkdtempSync(path.join(tmpdir(), 'quirky-knowledge-measure-'))
  try {
    const host = await loadHost(folder)
    const extension = await shippedExtension(host)
    const replays = []
    for (const { name, topics, mostChanges } of REPLAYS) {
      const run = (knows) => runReplay(host, { command, extension, knows, topics })
      replays.push({ replay: name, mostChanges, without: await run(false), with: await run(true) })
    }
    const { piBoltVersion, piVersion, platform } = await readVersions(command)
    return {
      piBoltVersion,
      piVersion,
      platform,
      model: 'stand-in',
      weights: { cacheWrite: CACHE_WRITE, cacheRead: CACHE_READ },
      notMeasured: [
        'whether a real model works better with the entries',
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
  for (const { replay, without, with: knowing } of replays) {
    console.log(
      [
        replay,
        `requests ${without.requests} → ${knowing.requests}`,
        `the chat read again ${without.rereads} → ${knowing.rereads} times`,
        `the entries changed ${knowing.entriesChanged} times, the system prompt ${knowing.systemPromptChanged}`,
        `all requests ${change(without.allRequestBytes, knowing.allRequestBytes)} bytes`,
        `not reusable ${change(without.newBytes, knowing.newBytes)}`,
        `weighted by what a cache costs ${change(without.weightedBytes, knowing.weightedBytes)}`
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
    console.error('Usage: measure-project-knowledge.mjs <pi-bolt program> [--save <folder>]')
    process.exit(2)
  }
  const measurements = await measureProjectKnowledge(path.resolve(positionals[0]))
  printMeasurements(measurements)
  if (values.save) {
    const { piBoltVersion, platform } = measurements
    const file = path.join(path.resolve(values.save), `${piBoltVersion}-${platform}.json`)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, `${JSON.stringify(measurements, null, 2)}\n`)
  }
  process.exitCode = measurements.replays.some(
    ({ mostChanges, with: knowing }) => knowing.entriesChanged > mostChanges
  )
    ? 1
    : 0
}
