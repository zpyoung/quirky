import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import plugin from './src/worker.ts'

const workspace = { projectKey: 'project:p1', workspaceId: 'worktree:w1' }
const digest = (text) => createHash('sha256').update(text).digest('hex')
const omitted = {
  secret: 0,
  generated: 0,
  binary: 0,
  oversized: 0,
  link: 0,
  unsupported: 0,
  unavailable: 0,
  changed: 0,
  unreadable: 0,
  limit: 0
}

/** Stands in for a host over one mutable file and serves a page of `pageLines` lines at a time. */
function sourceHost(initial, pageLines = 1) {
  const disk = { text: initial }
  const open = new Map()
  const sourceOf = (snapshot) => ({
    hostId: 'local',
    ...workspace,
    kind: 'git',
    tree: 'working',
    headCommit: 'a'.repeat(40),
    baseCommit: null,
    manifestDigest: digest(snapshot.text)
  })
  const sourceSnapshots = {
    async open({ operationId, select }) {
      const [file] = select?.files ?? []
      const snapshot = {
        operationId,
        text: disk.text,
        stale: !!file?.contentDigest && file.contentDigest !== digest(disk.text)
      }
      const handle = `handle-${operationId}`
      open.set(handle, snapshot)
      return {
        status: 'open',
        handle,
        expiresAt: 1,
        source: sourceOf(snapshot),
        coverage: { state: 'complete', files: 1, bytes: snapshot.text.length, omitted },
        openMs: 1
      }
    },
    async list({ handle, cursor }) {
      const { text } = open.get(handle)
      const [relativePath, next] = cursor ? ['src/b.ts', null] : ['src/a.ts', '1']
      return {
        status: 'ok',
        items: [
          { relativePath, contentDigest: digest(text), bytes: 1, lines: 3, origin: 'working' }
        ],
        cursor: next,
        source: sourceOf(open.get(handle)),
        coverage: { state: 'complete', files: 2, bytes: 2, omitted },
        expiresAt: 1
      }
    },
    async read({ handle, relativePath, startLine, endLine, cursor }) {
      const snapshot = open.get(handle)
      if (!snapshot) {
        return { status: 'unavailable', reason: 'handle_unavailable' }
      }
      if (snapshot.stale) {
        return { status: 'stale' }
      }
      const [from, to] = cursor ? cursor.split('.').map(Number) : [startLine, endLine]
      const last = Math.min(to, from + pageLines - 1)
      return {
        status: 'ok',
        text: snapshot.text
          .split('\n')
          .slice(from - 1, last)
          .map((line) => `${line}\n`)
          .join(''),
        cursor: last < to ? `${last + 1}.${to}` : null,
        citation: {
          source: sourceOf(snapshot),
          coverage: 'complete',
          anchor: {
            relativePath,
            startLine: from,
            endLine: last,
            contentDigest: digest(snapshot.text)
          }
        },
        expiresAt: 1
      }
    },
    async close({ operationId }) {
      return { closed: open.delete(`handle-${operationId}`), usage: null }
    }
  }
  return { ctx: { sourceSnapshots }, disk, open }
}

const commands = ['source.survey', 'source.cite', 'source.resolve']

test('surveys every page of the manifest and gives the handle back', async () => {
  const invoke = await preparePlugin(plugin, commands)
  const { ctx, open } = sourceHost('one\n')
  const result = await invoke('source.survey', ctx, { operationId: 'op-1', ...workspace })
  assert.equal(result.lines, 6)
  assert.equal(result.coverage.state, 'complete')
  assert.equal(open.size, 0)
})

test('saves a citation without the handle and resolves it under new access', async () => {
  const invoke = await preparePlugin(plugin, commands)
  const { ctx, open } = sourceHost('one\ntwo\nthree\n')
  const cited = await invoke('source.cite', ctx, {
    operationId: 'op-1',
    ...workspace,
    relativePath: 'src/a.ts',
    startLine: 2,
    endLine: 3
  })
  assert.deepEqual(cited.citation.anchor, {
    relativePath: 'src/a.ts',
    startLine: 2,
    endLine: 3,
    contentDigest: digest('one\ntwo\nthree\n')
  })
  assert.doesNotMatch(JSON.stringify(cited), /handle|three/)
  assert.equal(open.size, 0)
  const resolved = await invoke('source.resolve', ctx, {
    operationId: 'op-2',
    citation: cited.citation
  })
  assert.deepEqual(resolved, { status: 'resolved', text: 'two\nthree\n' })
})

test('reports a replaced file as stale and never returns the new text', async () => {
  const invoke = await preparePlugin(plugin, commands)
  const { ctx, disk, open } = sourceHost('one\n')
  const { citation } = await invoke('source.cite', ctx, {
    operationId: 'op-1',
    ...workspace,
    relativePath: 'src/a.ts',
    startLine: 1,
    endLine: 1
  })
  disk.text = 'replacement\n'
  assert.deepEqual(await invoke('source.resolve', ctx, { operationId: 'op-2', citation }), {
    status: 'stale'
  })
  assert.equal(open.size, 0)
})
