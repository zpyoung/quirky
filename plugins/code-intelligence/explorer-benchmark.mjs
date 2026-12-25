// Run by the standalone kit workflow on a large system that calls itself in circles.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { loadIndex } from './repository-slice.mjs'

const [reportPath] = process.argv.slice(2)
const CAPABILITIES = 3000
/** What one page may weigh on its way to a window or a paired device. */
const PAGE_BYTES = 64 * 1024
const HUB = { path: 'src/shared/hub.ts', symbol: 'hub' }
const scratch = mkdtempSync(join(tmpdir(), 'code-intelligence-explorer-'))

async function measure() {
  const {
    cyclicWorkspace,
    explorerCommands,
    IndexStore,
    openIndexDb,
    openMappings,
    openObservations,
    RefreshSessions,
    sourceHost
  } = await loadIndex(scratch)
  const host = sourceHost(cyclicWorkspace(CAPABILITIES))
  const store = new IndexStore(openIndexDb(scratch))
  const sessions = new RefreshSessions(store)
  const observations = openObservations(scratch)
  const mappings = openMappings(scratch)
  let modulesRead = 0
  const body = store.body.bind(store)
  store.body = (id) => {
    modulesRead += 1
    return body(id)
  }
  const { projectKey, workspaceId } = host
  const ask = async (command, input, budget) => {
    const readBefore = modulesRead
    const started = performance.now()
    const answer = await explorerCommands[command](
      host.context(scratch, 'desktop'),
      { projectKey, ...input },
      async () => ({ store, sessions, observations, mappings, budget })
    )
    const ms = Math.round((performance.now() - started) * 10) / 10
    const bytes = Buffer.byteLength(JSON.stringify(answer))
    return { answer, measured: { ms, bytes, modulesRead: modulesRead - readBefore } }
  }
  const page = async (command, input) => {
    const { answer, measured } = await ask(command, input)
    assert.equal(answer.status, 'ok', JSON.stringify(answer))
    assert.ok(measured.bytes <= PAGE_BYTES, `${command} answered with ${measured.bytes} bytes`)
    return { answer, measured }
  }

  try {
    let built
    do {
      const view = { operationId: 'benchmark-1', workspaceId, tree: 'working' }
      built = (await ask('explorer.refresh', view)).answer
    } while (built.status === 'building')
    assert.equal(built.status, 'ready', JSON.stringify(built))
    const { generationId } = built.index

    const first = await page('explorer.capabilities', { generationId, query: {} })
    assert.equal(first.measured.modulesRead, 0)
    const last = await page('explorer.capabilities', {
      generationId,
      query: { text: `ring:step-${CAPABILITIES - 1}` }
    })
    assert.equal(last.answer.items.length, 1)
    const { start } = last.answer.items[0]
    const handlers = await page('explorer.handlers', { generationId, start })
    const [{ next }] = handlers.answer.handlers
    const steps = await page('explorer.steps', { generationId, start: next, direction: 'leads_to' })
    const hub = { generationId, start: HUB, direction: 'used_by' }
    const crowded = await page('explorer.steps', hub)
    assert.notEqual(crowded.answer.cursor, null)

    // A clock that runs ahead makes the question let others in after every module.
    let now = 0
    const slow = { now: () => (now += 30), elapsedMs: Number.MAX_SAFE_INTEGER }
    const requestId = 'benchmark-2'
    const left = ask('explorer.steps', { ...hub, requestId }, slow)
    await nextTurn()
    const asked = performance.now()
    const { answer } = await ask('explorer.cancel', { target: requestId })
    assert.deepEqual(answer, { status: 'ok', cancelled: true })
    const stopped = await left
    assert.deepEqual(stopped.answer, { status: 'unavailable', reason: 'cancelled' })
    assert.ok(stopped.measured.modulesRead < crowded.measured.modulesRead)

    return {
      node: process.version,
      capabilities: CAPABILITIES,
      pages: {
        firstCapabilities: first.measured,
        search: last.measured,
        handlers: handlers.measured,
        steps: steps.measured,
        crowdedSteps: crowded.measured
      },
      cancellation: {
        ms: Math.round((performance.now() - asked) * 10) / 10,
        modulesRead: stopped.measured.modulesRead
      }
    }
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
