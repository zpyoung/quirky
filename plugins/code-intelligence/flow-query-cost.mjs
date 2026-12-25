// Run by the standalone kit workflow: what cited answers cost beside reading the same source again.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadIndex, sliceFiles } from './repository-slice.mjs'

const [reportPath, repository = process.env.GITHUB_WORKSPACE] = process.argv.slice(2)
if (!repository) {
  throw new Error('Usage: node flow-query-cost.mjs <report.json> <repository>')
}

const FOLDERS = ['src/preload', 'src/main/ipc', 'src/main/plugins']
/** A planner, a reviewer, a loop and a pipeline that need the same path. */
const CONSUMERS = 4
const QUESTIONS = [
  { ask: 'trace_flow', start: { transport: 'electron-ipc', name: 'plugins:list' } },
  { ask: 'trace_flow', start: { transport: 'preload-bridge', name: 'api.plugins.list' } }
]
const scratch = mkdtempSync(join(tmpdir(), 'code-intelligence-cost-'))
/** No tokenizer here. Four bytes a token is the usual estimate for code and English. */
const tokens = (bytes) => Math.ceil(bytes / 4)
const size = (value) => Buffer.byteLength(typeof value === 'string' ? value : JSON.stringify(value))

async function measure() {
  const {
    sourceHost,
    runTool,
    RefreshSessions,
    openIndexDb,
    IndexStore,
    openObservations,
    openMappings
  } = await loadIndex(scratch)
  const files = sliceFiles(repository, FOLDERS)
  const host = sourceHost(files)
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
      refreshed = await call('refresh_index', { operationId: 'flow-query-cost', workspaceId })
    } while (refreshed.status === 'building')
    assert.equal(refreshed.status, 'ready', JSON.stringify(refreshed))
    const index = { generationId: refreshed.generation.id }
    const report = []
    for (const { ask, start } of QUESTIONS) {
      const question = { ask, index, start }
      const full = await call(ask, { index, start })
      const answers = []
      const milliseconds = []
      for (let at = 0; at < CONSUMERS; at += 1) {
        const from = performance.now()
        const answer = await call('cited_summary', { question })
        milliseconds.push(Math.round((performance.now() - from) * 100) / 100)
        answers.push(answer)
      }
      const [first] = answers
      assert.ok(first.shown > 0, first.text)
      assert.ok(size(first.text) <= 3000)
      answers.forEach((answer) => assert.deepEqual(answer, first))
      // Without the index each consumer searches once for the name and opens every file on the path.
      const paths = [...new Set(first.citations.map(({ path }) => path))]
      const read = paths.reduce((bytes, path) => bytes + size(files[path]), 0)
      const cited = { toolCalls: CONSUMERS, tokens: tokens(size(first.text)) * CONSUMERS }
      const discovery = {
        toolCalls: (1 + paths.length) * CONSUMERS,
        tokens: tokens(read) * CONSUMERS
      }
      assert.ok(cited.tokens < discovery.tokens && cited.toolCalls < discovery.toolCalls)
      report.push({
        question: { ask, start },
        consumers: CONSUMERS,
        /** What a prompt holds. A tool call also returns the citations as data. */
        cited,
        citedWithData: { toolCalls: CONSUMERS, tokens: tokens(size(first)) * CONSUMERS },
        fullAnswer: { toolCalls: CONSUMERS, tokens: tokens(size(full)) * CONSUMERS },
        discovery: { ...discovery, files: paths },
        milliseconds
      })
    }
    return { tokenEstimate: 'bytes / 4', index: refreshed.generation.id, questions: report }
  } finally {
    store.close()
    observations.close()
    mappings?.close()
  }
}

try {
  const report = JSON.stringify(await measure(), null, 2)
  console.log(report)
  if (reportPath) {
    writeFileSync(reportPath, `${report}\n`, { flag: 'wx' })
  }
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
