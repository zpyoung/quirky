import assert from 'node:assert/strict'
import { test } from 'node:test'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import plugin from './src/worker.ts'

const input = {
  operationId: 'op-1',
  projectKey: 'project:p1',
  workspaceId: 'worktree:w1',
  relativePath: 'src/app.ts',
  contentDigest: 'a'.repeat(64),
  kind: 'definition',
  line: 4,
  column: 2
}
const location = {
  origin: 'source',
  relativePath: 'src/lib.ts',
  contentDigest: 'b'.repeat(64),
  range: { startLine: 1, startColumn: 1, endLine: 1, endColumn: 5 }
}

/** Stands in for a host that gives one answer and records what it was asked. */
function languageHost({ opened = { status: 'open', lease: 'lease-1' }, answer }) {
  const calls = []
  const recorded = (method, result) => async (params) => {
    calls.push([method, params])
    return result
  }
  const languageNavigation = {
    open: recorded('open', opened),
    query: recorded('query', answer),
    close: recorded('close', { closed: true, usage: null })
  }
  return { ctx: { languageNavigation }, calls }
}

const locateWith = async (host, change = {}) => {
  const invoke = await preparePlugin(plugin, ['language.locate'])
  return invoke('language.locate', host.ctx, { ...input, ...change })
}

test('asks about the exact document and gives the lease back', async () => {
  const host = languageHost({ answer: { status: 'ok', locations: [location], partial: [] } })
  assert.deepEqual(await locateWith(host), {
    status: 'located',
    locations: [location],
    partial: []
  })
  assert.deepEqual(
    host.calls.map(([method]) => method),
    ['open', 'query', 'close']
  )
  assert.equal(host.calls[0][1].language, 'typescript')
  assert.deepEqual(host.calls[1][1], {
    operationId: 'op-1',
    projectKey: 'project:p1',
    lease: 'lease-1',
    kind: 'definition',
    document: { relativePath: 'src/app.ts', contentDigest: 'a'.repeat(64) },
    position: { line: 4, column: 2 }
  })
})

test('falls back to text search where no server can answer', async () => {
  const host = languageHost({
    opened: { status: 'unavailable', reason: 'unsupported_language' }
  })
  assert.deepEqual(await locateWith(host, { relativePath: 'src/main.rs' }), {
    status: 'search_text',
    reason: 'unsupported_language'
  })
  assert.deepEqual(
    host.calls.map(([method]) => method),
    ['open', 'close']
  )
  assert.equal(host.calls[0][1].language, 'rs')
})

test('does not take an empty partial answer for proof, or hide a stale one', async () => {
  const partial = languageHost({
    answer: { status: 'ok', locations: [], partial: ['unresolved_imports'] }
  })
  assert.deepEqual(await locateWith(partial), {
    status: 'search_text',
    reason: 'unresolved_imports'
  })
  const stale = languageHost({ answer: { status: 'stale' } })
  assert.deepEqual(await locateWith(stale), { status: 'stale' })
})
