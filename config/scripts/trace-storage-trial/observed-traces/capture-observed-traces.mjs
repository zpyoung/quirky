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
import { pinDrift, pinsOf } from './observed-part-pins.mjs'

const SHAPES = path.join(import.meta.dirname, 'observed-shapes.json')
const EXPECTED = path.join(import.meta.dirname, 'expected-matches.json')
const TRIAL = 'config/scripts/trace-storage-trial'
const USAGE =
  'Usage: capture-observed-traces.mjs --part <tuning|heldOut> --pi-bolt <program> [--cache <folder>] (--save | --check)'

/**
 * Runs one part's chats through the real Pi-Bolt program and Observe, with a stand-in model.
 * `--save` writes the corpus, its shape and the reference's matches. `--check` captures again and fails
 * when the pinned corpus no longer stands for that capture. Every capture has its own fingerprint keys.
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
  const shape = {
    ...origin,
    projects: projects.map((project) => pinsOf(project, project.status.stored.bytes))
  }
  if (!save) {
    const drift = pinDrift(shapes[part].projects, shape.projects)
    if (drift.length > 0) {
      console.error(`${drift.join('\n')}\n\n${refreshSteps(part)}`)
      process.exitCode = 1
      return
    }
    console.log(`The pinned ${part} part still stands for what Observe records.`)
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

/** The commands that replace a part, to run from the repository's root. */
function refreshSteps(part) {
  const release = `/tmp/pi-bolt-${OBSERVED_PARTS[part].piBolt}`
  const program = `${release}/pi-bolt-linux-x64/pi`
  const refresh = [
    `The pinned ${part} part no longer stands for what Observe records. If that change is meant, pin it again:`,
    `  node config/scripts/pi-bolt-probe/download-pi-bolt-release.mjs ${OBSERVED_PARTS[part].piBolt} linux-x64 ${release}`,
    `  node ${TRIAL}/observed-traces/capture-observed-traces.mjs --part ${part} --save --pi-bolt ${program}`,
    `  ./node_modules/.bin/oxfmt ${TRIAL}/observed-traces/*.json`
  ]
  const measure = [
    'This part decides, so commit the pins and measure again. Then put the new results and decision.md in',
    `${TRIAL}/results/workloads:`,
    `  node ${TRIAL}/install-candidates.mjs /tmp/trace-candidates`,
    `  node ${TRIAL}/measure-observe-cost.mjs --pi-bolt ${program} --candidates /tmp/trace-candidates /tmp/workload-report/observe-cost.json`,
    `  node ${TRIAL}/run-workload-comparison.mjs --observe /tmp/workload-report/observe-cost.json /tmp/trace-candidates /tmp/workload-report`
  ]
  return [...refresh, ...(part === 'heldOut' ? measure : [])].join('\n')
}

await main()
