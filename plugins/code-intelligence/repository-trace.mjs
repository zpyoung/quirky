// Run by the standalone kit workflow: follows real capabilities of Quirky through its own source.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadIndex, sliceFiles } from './repository-slice.mjs'

const [reportPath, repository = process.env.GITHUB_WORKSPACE] = process.argv.slice(2)
if (!repository) {
  throw new Error('Usage: node repository-trace.mjs <report.json> <repository>')
}

const FOLDERS = [
  'src/preload',
  'src/main/ipc',
  'src/main/plugins',
  'plugins/pipelines',
  'plugins/workstreams'
]
/** What Pipelines asks of Workstreams to launch a worker and to have a decision resolved. */
const SCOPE_OPERATIONS = ['scope.startWorker', 'scope.changes', 'scope.requestDecision']
const STAGE_LAUNCH = 'plugins/pipelines/src/engine/stage-launch.ts'
const LAUNCH_REQUEST = 'plugins/pipelines/src/engine/stage-launch-repeat.ts'
const scratch = mkdtempSync(join(tmpdir(), 'code-intelligence-trace-'))

function summary({ status, limits, total, evidence, steps }) {
  return {
    status,
    limits,
    total,
    evidence,
    steps: steps
      .filter(({ depth }) => depth <= 2)
      .map((step) => ({
        direction: step.direction,
        kind: step.kind,
        status: step.status,
        reason: step.reason,
        via: step.via?.name,
        from: step.from && `${step.from.path}#${step.from.symbol}`,
        to: step.to && `${step.to.path}#${step.to.symbol}`
      }))
  }
}

async function findCall(call, index, path, name) {
  let cursor = null
  do {
    const page = await call('read_module', {
      ...index,
      path,
      section: 'calls',
      ...(cursor ? { cursor } : {})
    })
    const found = page.items.find(({ label }) => label === name)
    if (found) {
      return found
    }
    cursor = page.cursor
  } while (cursor)
  assert.fail(`Pipelines no longer calls ${name} in ${path}`)
}

/** What Pipelines does when Workstreams launched a worker and the answer never came. */
async function lostLaunch(call, index) {
  const request = await findCall(call, index, LAUNCH_REQUEST, 'scope.startWorker')
  const question = {
    index,
    start: { path: STAGE_LAUNCH, symbol: 'launchStageWorkerForRun' },
    target: { path: LAUNCH_REQUEST, range: request.range },
    fault: 'lost_acknowledgement'
  }
  const answer = await call('analyze_failure', question)
  const steps = [...answer.steps]
  for (let next = answer.cursor; next !== null;) {
    const page = await call('analyze_failure', { ...question, cursor: next })
    steps.push(...page.steps)
    next = page.cursor
  }
  assert.equal(answer.flows[0]?.remote, 'uncertain')
  // The launch spreads its stored request, so the index can't claim to have seen the key in it.
  assert.equal(answer.flows[0].failed.repeatKey, undefined)
  // The handler returns an answer that arrived meanwhile, or throws, so binding isn't ruled out.
  const affected = steps.filter(({ category }) => category === 'affected')
  assert.equal(
    affected.find(({ name }) => name.endsWith('.commitRun'))?.reason,
    'handler_outcome_varies'
  )
  assert.ok(affected.every(({ basis }) => basis.length > 0))
  const { status, limits, summary: categories, frames, risks } = answer
  return {
    status,
    limits,
    categories,
    affected: affected.map(({ name, reason }) => [name, reason]),
    frames: frames.map(
      (frame) => `${frame.function.path}#${frame.function.symbol} ${frame.result}`
    ),
    risks: risks.map(({ kind, evidence }) => [kind, evidence])
  }
}

async function trace() {
  const {
    sourceHost,
    runTool,
    RefreshSessions,
    openIndexDb,
    openObservations,
    openMappings,
    IndexStore
  } = await loadIndex(scratch)
  const host = sourceHost(sliceFiles(repository, FOLDERS))
  const store = new IndexStore(openIndexDb(scratch))
  const sessions = new RefreshSessions(store)
  const observations = openObservations(scratch)
  const mappings = openMappings(scratch)
  const { projectKey, workspaceId } = host
  const call = async (name, input) => {
    const answer = await runTool(
      host.context(scratch),
      { method: 'call', projectKey, name, input },
      async () => ({ store, sessions, observations, mappings })
    )
    assert.ok(answer.ok, JSON.stringify(answer))
    return answer.value
  }
  try {
    let refreshed
    do {
      refreshed = await call('refresh_index', { operationId: 'repository-trace', workspaceId })
    } while (refreshed.status === 'building')
    assert.equal(refreshed.status, 'ready', JSON.stringify(refreshed))
    const index = { generationId: refreshed.generation.id }
    const ask = (start) => call('trace_flow', { index, start, depth: 3 })

    const report = {}
    const bridge = await ask({ transport: 'preload-bridge', name: 'api.plugins.list' })
    report['api.plugins.list'] = summary(bridge)
    const crossing = bridge.steps.find(({ via }) => via?.transport === 'electron-ipc')
    assert.equal(crossing?.via.name, 'plugins:list')
    assert.equal(crossing.status, 'resolved')
    assert.equal(crossing.to.path, 'src/main/ipc/plugins.ts')

    for (const name of SCOPE_OPERATIONS) {
      const start = {
        transport: 'plugin-request',
        provider: 'quirky.workstreams',
        consumer: 'quirky.pipelines',
        name,
        version: 1
      }
      const flow = await ask(start)
      report[name] = summary(flow)
      // Workstreams registers these in a loop, so the index can't prove which handler it is.
      assert.deepEqual(flow.evidence, {
        declared: 'yes',
        registered: 'unproven',
        callers: 'production'
      })
      const callers = flow.steps.filter(({ depth, direction }) => {
        return direction === 'upstream' && depth === 1
      })
      assert.ok(
        callers.some(({ from }) => from?.path === 'plugins/pipelines/src/engine/scope-port.ts')
      )
      assert.equal((await ask({ ...start, version: 2 })).steps[0].reason, 'incompatible_version')
    }
    report.lostLaunch = await lostLaunch(call, index)
    return report
  } finally {
    store.close()
    observations.close()
    mappings?.close()
  }
}

try {
  const report = JSON.stringify(await trace(), null, 2)
  console.log(report)
  if (reportPath) {
    writeFileSync(reportPath, `${report}\n`, { flag: 'wx' })
  }
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
