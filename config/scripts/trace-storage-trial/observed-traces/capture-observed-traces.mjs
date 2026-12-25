import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { gzipSync } from 'node:zlib'
import { loadHost } from '../../pi-bolt-probe/harness-bridge-host.mjs'
import { readVersions } from '../../pi-bolt-probe/probe-run.mjs'
import { captureProject, openTasks } from './observed-chat-capture.mjs'
import { chatsOf, OBSERVED_PARTS } from './observed-chat-scripts.mjs'
import { expectedMatches } from './observed-answers.mjs'
import { traceShape } from './observed-trace-shape.mjs'

const SHAPES = path.join(import.meta.dirname, 'observed-shapes.json')
const EXPECTED = path.join(import.meta.dirname, 'expected-matches.json')
const USAGE =
  'Usage: capture-observed-traces.mjs --part <tuning|heldOut> --pi-bolt <program> [--cache <folder>] (--save | --check)'

/**
 * Runs one part's chats through the real Pi-Bolt program and Observe, with a stand-in model.
 * `--save` writes the corpus, its shape and the reference's matches. `--check` captures again and compares the shape only,
 * because every capture has its own fingerprint keys.
 */
async function main() {
  const { values } = parseArgs({
    options: {
      part: { type: 'string' },
      'pi-bolt': { type: 'string' },
      cache: { type: 'string' },
      save: { type: 'boolean', default: false },
      check: { type: 'boolean', default: false }
    }
  })
  const part = OBSERVED_PARTS[values.part]
  if (!part || !values['pi-bolt'] || values.save === values.check) {
    throw new Error(USAGE)
  }
  const command = path.resolve(values['pi-bolt'])
  const { piBoltVersion } = await readVersions(command)
  assert.equal(piBoltVersion, part.piBolt, 'this part is captured with another Pi-Bolt release')
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'observed-traces-')))
  try {
    const host = await loadHost(root)
    const tasks = await openTasks({
      root: path.join(root, 'tasks'),
      cacheFolder: values.cache ? path.resolve(values.cache) : path.join(root, 'task-source.git')
    })
    const projects = []
    for (const [index, project] of part.projects.entries()) {
      const captured = await captureProject(host, {
        command,
        directory: path.join(root, `observe-${index}`),
        workspaceKind: project.workspaceKind,
        chats: chatsOf(part, project, tasks, index)
      })
      const { refused, removed, missing } = captured.status.lost
      assert.deepEqual({ refused, removed, missing }, { refused: 0, removed: 0, missing: 0 })
      projects.push(captured)
      console.log(
        `${project.workspaceKind}: ${captured.chats.length} chats, ${captured.batches.length} deliveries, ${captured.status.stored.events} events, ${captured.status.stored.bytes} bytes held`
      )
    }
    settle(values, projects, { piBolt: piBoltVersion, taskCorpusDigest: tasks.corpusDigest })
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  }
}

function settle({ part, save }, projects, origin) {
  const shapes = JSON.parse(readFileSync(SHAPES, 'utf8'))
  const shape = { ...origin, projects: projects.map(traceShape) }
  if (!save) {
    assert.deepEqual(shape, shapes[part])
    console.log(`The ${part} part has the pinned shape.`)
    return
  }
  const corpus = {
    version: 1,
    ...origin,
    projects: projects.map(({ workspaceKind, chats, batches, status }) => ({
      workspaceKind,
      chats: chats.map(({ name, planted }) => ({ name, planted })),
      heldBytes: status.stored.bytes,
      batches
    }))
  }
  writeFileSync(
    path.join(import.meta.dirname, `${part}.json.gz`),
    gzipSync(JSON.stringify(corpus), { level: 9 })
  )
  const expected = JSON.parse(readFileSync(EXPECTED, 'utf8'))
  writeFileSync(
    EXPECTED,
    `${JSON.stringify({ ...expected, [part]: expectedMatches(part) }, null, 1)}\n`
  )
  writeFileSync(SHAPES, `${JSON.stringify({ ...shapes, [part]: shape }, null, 2)}\n`)
}

await main()
