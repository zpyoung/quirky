// Run by the standalone kit workflow: matches the spans that the interrupted Loop fixture just
// recorded to the source they came from, and asks again after a restart.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadIndex, sliceFiles } from './repository-slice.mjs'

const [reportPath, repository, recorded] = process.argv.slice(2)
if (!recorded) {
  throw new Error('Usage: node recovery-replay.mjs <report.json> <repository> <recorded spans>')
}

const FOLDER = 'src/main/fork-loops'
const LAUNCH = `${FOLDER}/agent-session-relaunch.ts#relaunchAgentInNewTab`
const SEND = `${FOLDER}/loop-agent-session.ts#sendAgentPrompt`
/** Agent writes aren't in the step manifest, so they stay unmatched. */
const EXPECTED = {
  recovered: {
    observed: { [LAUNCH]: [2], [SEND]: [1, 3] },
    withoutSpan: [],
    spans: { held: 4, expected: 4 },
    matches: { explicit: 3, inferred: 0, ambiguous: 0, unmatched: 1 },
    missing: [],
    retry: [1, 3]
  },
  // The launch ran, and its span was left out.
  failed: {
    observed: { [SEND]: [1, 4] },
    withoutSpan: [LAUNCH],
    spans: { held: 4, expected: 5 },
    matches: { explicit: 2, inferred: 0, ambiguous: 0, unmatched: 2 },
    missing: [{ from: 3, to: 3 }],
    retry: [1, 4]
  }
}

const git = (...args) =>
  execFileSync('git', ['-C', repository, ...args], { encoding: 'utf8' }).trim()

function rowsOf({ steps, spans, attempts, coverage }) {
  const sequences = new Map(spans.map(({ id, sequence }) => [id, sequence]))
  const placeOf = ({ direction, from, to }) => {
    const { path, symbol } = direction === 'upstream' ? from : to
    return `${path}#${symbol}`
  }
  const withStatus = (status) => steps.filter(({ observation }) => observation.status === status)
  return {
    observed: Object.fromEntries(
      withStatus('observed').map((step) => [
        placeOf(step),
        step.observation.spans.map((id) => sequences.get(id))
      ])
    ),
    withoutSpan: withStatus('unknown')
      .filter(({ observation }) => observation.reason === 'no_span')
      .map(placeOf),
    spans: coverage.spans,
    matches: coverage.matches,
    missing: coverage.streams[0].missing,
    retry: attempts[0].spans.map(({ span }) => sequences.get(span))
  }
}

async function replay(scratch) {
  assert.equal(git('status', '--porcelain', '--', FOLDER), '', 'The source has changes')
  const headCommit = git('rev-parse', 'HEAD')
  const index = await loadIndex(scratch)
  const owner = index.ownerInbox()
  const host = index.sourceHost(sliceFiles(repository, [FOLDER]), {
    headCommit,
    ownerApprovals: owner.ownerApprovals
  })
  const { projectKey, workspaceId } = host
  const start = () => {
    const store = new index.IndexStore(index.openIndexDb(scratch))
    const sessions = new index.RefreshSessions(store)
    return {
      store,
      sessions,
      observations: index.openObservations(scratch),
      mappings: index.openMappings(scratch)
    }
  }
  let opened = start()
  const stop = () => {
    opened.store.close()
    opened.observations.close()
    opened.mappings?.close()
  }
  const call = async (name, input) => {
    const request = { method: 'call', projectKey, name, input }
    const answer = await index.runTool(host.context(scratch), request, async () => opened)
    assert.ok(answer.ok, JSON.stringify(answer))
    return answer.value
  }
  const matched = async (question) => {
    const { cursor, ...whole } = await call('match_observations', question)
    for (let next = cursor; next !== null;) {
      const page = await call('match_observations', { ...question, cursor: next })
      whole.steps.push(...page.steps)
      whole.spans.push(...page.spans)
      next = page.cursor
    }
    return whole
  }

  try {
    let refreshed
    do {
      refreshed = await call('refresh_index', {
        operationId: 'recovery-replay',
        workspaceId,
        tree: 'head'
      })
    } while (refreshed.status === 'building')
    assert.equal(refreshed.status, 'ready', JSON.stringify(refreshed))
    const steps = readFileSync(
      join(repository, 'plugins/code-intelligence/src/fixtures/interrupted-loop/steps.json'),
      'utf8'
    )

    const report = {}
    for (const [name, expected] of Object.entries(EXPECTED)) {
      const text = readFileSync(join(recorded, `${name}.json`), 'utf8')
      const { attributes } = JSON.parse(text).resourceSpans[0].resource
      const recordedAs = (key) => attributes.find((one) => one.key === key).value.stringValue
      const { approvalId } = await call('request_observations', {
        binding: {
          workspaceId,
          source: recordedAs('service.name'),
          environment: recordedAs('deployment.environment.name'),
          run: recordedAs('quirky.run.id'),
          build: { kind: 'commit', digest: headCommit }
        }
      })
      owner.answer('approve')
      const imported = await call('import_observations', { approvalId, export: { text } })
      assert.equal(imported.status, 'imported', JSON.stringify(imported))

      const question = {
        approvalId,
        index: { generationId: refreshed.generation.id },
        start: { path: `${FOLDER}/loop-driver.ts`, symbol: 'LoopDriver.runIteration' },
        depth: 3,
        nodes: 400,
        files: [{ text: steps }]
      }
      const answer = await matched(question)
      const rows = rowsOf(answer)
      assert.deepEqual(rows, expected)
      assert.deepEqual(
        answer.failures.map(({ effect }) => effect),
        ['uncertain']
      )
      assert.equal(answer.checkOutcomes, 'unavailable')

      stop()
      opened = start()
      assert.deepEqual(await matched(question), answer)
      report[name] = {
        status: answer.status,
        limits: answer.limits,
        source: answer.generation.source,
        ...rows,
        steps: answer.coverage.steps
      }
    }
    return report
  } finally {
    stop()
  }
}

const scratch = mkdtempSync(join(tmpdir(), 'code-intelligence-replay-'))
try {
  const report = JSON.stringify(await replay(scratch), null, 2)
  console.log(report)
  writeFileSync(reportPath, `${report}\n`, { flag: 'wx' })
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
