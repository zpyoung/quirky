// Runs the real trajectory store owner against the pinned TrajectDB on disposable folders.
// node config/scripts/trajectdb-conformance/run.mjs <download folder> <report.json>
import assert from 'node:assert/strict'
import { execFileSync, fork, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createServer } from 'node:http'
import { connect, createServer as createTcpServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import { fetchTrajectdb, TRAJECTDB_RELEASE } from '../trajectdb-release.mjs'
import { bundleProduct, findStoreImporters, loadProduct } from './product-bundle.mjs'

const [downloads, reportFile] = process.argv.slice(2)
assert(downloads && reportFile, 'Usage: run.mjs <download folder> <report.json>')

const root = mkdtempSync(path.join(tmpdir(), 'trajectdb-conformance-'))
const fetched = await fetchTrajectdb(path.resolve(downloads))
const bundle = await bundleProduct(root)
const product = loadProduct(bundle)
const { createTrajectoryStoreOwner, projectTrajectory, TRAJECTORY_SCENARIOS } = product
const cleanups = []
const results = []

const newFolder = (name) => mkdtempSync(path.join(root, `${name}-`))
const milliseconds = (from) => Math.round(performance.now() - from)

async function scenario(name, run) {
  const from = performance.now()
  try {
    const observed = await run()
    results.push({ name, passed: true, milliseconds: milliseconds(from), observed })
  } catch (error) {
    const failure = String(error?.message ?? error).replaceAll(root, '<folder>')
    results.push({ name, passed: false, milliseconds: milliseconds(from), failure })
  }
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
  const last = results.at(-1)
  console.log(`${last.passed ? 'ok  ' : 'FAIL'} ${last.milliseconds} ms  ${name}`)
  if (!last.passed) {
    console.log(`     ${last.failure}`)
  }
}

async function until(condition, what, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs
  while (!(await condition())) {
    assert(Date.now() < deadline, `Timed out: ${what}`)
    await delay(50)
  }
}

async function freePort() {
  const server = createTcpServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address()
  server.close()
  await once(server, 'close')
  return port
}

/** A port another program holds without listening. Node can only bind a port by listening on it. */
async function boundPort() {
  const bind =
    '$| = 1; my $s = IO::Socket::INET->new(LocalAddr => "127.0.0.1", Proto => "tcp") or die $@; print $s->sockport, "\\n"; <STDIN>'
  const holder = spawn('/usr/bin/perl', ['-MIO::Socket::INET', '-e', bind], {
    stdio: ['pipe', 'pipe', 'inherit']
  })
  const exited = once(holder, 'exit')
  cleanups.push(() => {
    holder.stdin.end()
    return exited
  })
  const [line] = await once(holder.stdout, 'data')
  return Number(line)
}

const listening = (port) =>
  new Promise((resolve) => {
    const socket = connect(port, '127.0.0.1')
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('error', () => resolve(false))
  })

/** The real program behind a script that writes down each launch, so launches can be counted. */
function countedProgram(folder, version = null) {
  const log = path.join(folder, 'launches.log')
  const program = path.join(folder, 'counted-program')
  writeFileSync(log, '')
  const answer = version ? `[ "$1" = --version ] && echo 'trajectdb ${version}' && exit 0\n` : ''
  writeFileSync(
    program,
    `#!/bin/sh\necho "$1" >> '${log}'\n${answer}exec '${fetched.program}' "$@"\n`
  )
  chmodSync(program, 0o755)
  const launches = () =>
    readFileSync(log, 'utf8')
      .split('\n')
      .filter((line) => line === 'serve').length
  return { program, launches }
}

function newOwner(folder = newFolder('quirky')) {
  const owner = createTrajectoryStoreOwner(folder)
  cleanups.push(() => owner.close())
  return { owner, folder }
}

/** Configures without waiting, then waits for the outcome through a check. */
async function connected(owner, configuration) {
  await owner.configure({ engine: 'trajectdb', program: null, dataFolder: null, ...configuration })
  return owner.check()
}

/** Resolves with the status the other process reports once it has tried to connect. */
async function secondProcess(folder) {
  const child = fork(path.join(import.meta.dirname, 'owner-process.mjs'), [bundle, folder])
  const exited = once(child, 'exit')
  cleanups.push(() => child.kill('SIGKILL'))
  const [status] = await once(child, 'message')
  return { child, exited, status }
}

/** A server the person runs, not Quirky. */
async function startOwnServer(port, dataFolder, keyFile) {
  const args = ['serve', '--data', path.join(dataFolder, 'db'), '--bind', `127.0.0.1:${port}`]
  const keys = keyFile ? ['--api-keys-file', keyFile] : []
  const child = spawn(fetched.program, [...args, '--clickhouse-tcp-port', '0', ...keys], {
    env: {},
    stdio: 'ignore'
  })
  const exited = once(child, 'exit')
  const stop = async () => {
    child.kill()
    await exited
  }
  cleanups.push(stop)
  await until(() => listening(port), 'own server listens')
  await until(
    async () => (await fetch(`http://127.0.0.1:${port}/readyz`)).ok,
    'own server is ready'
  )
  return { child, stop }
}

async function serveHttp(port, handler) {
  const server = createServer(handler).listen(port, '127.0.0.1')
  await once(server, 'listening')
  cleanups.push(() => {
    server.closeAllConnections()
    server.close()
  })
}

const expectState = (status, state, reason) =>
  assert.deepEqual([status.state, status.reason], [state, reason])

const serverPid = (dataFolder) =>
  Number(/\d+/.exec(readFileSync(path.join(dataFolder, 'db/.trajectdb.lock'), 'utf8'))[0])

async function readAll(store, scope, limit = 256) {
  const events = []
  let page = { cursor: null, more: true }
  while (page.more) {
    page = await store.history.read({ ...scope, cursor: page.cursor, limit })
    assert.equal(page.status, 'page')
    events.push(...page.events)
  }
  return { events, cursor: page.cursor }
}

const [parallel] = TRAJECTORY_SCENARIOS
const [launch] = parallel.deliveries

function synthetic(index, { project = 'project-a', run = 'run-a', ...changes } = {}) {
  return {
    ...launch,
    id: `event-${index}`,
    source: { id: 'synthetic', epoch: `${project}-${run}`, sequence: index },
    scope: { ...launch.scope, project, run },
    ...changes
  }
}

function openChatJournal(folder) {
  const session = { sessionId: 'session-1', workspaceId: 'workspace-1' }
  const journal = product.JournalHostDatabase.open(folder)
  product.publishJournalSessionEpoch(journal.db, session, 'epoch-1')
  let seq = 0
  return {
    append() {
      seq += 1
      product.insertJournalRow(journal.db, session.sessionId, {
        kind: 'epoch',
        reason: 'session_created',
        providerHandle: { kind: 'codex', threadId: 'thread-1' },
        v: product.AGENT_SESSION_JOURNAL_SCHEMA_VERSION,
        epoch: 'epoch-1',
        seq,
        fence: 0,
        ts: 1_700_000_000_000 + seq
      })
    },
    rows: () => [...product.iterateJournalEpochRows(journal.db, session.sessionId, 'epoch-1')],
    close: () => journal.close()
  }
}

const journalDigest = (folder) =>
  createHash('sha256')
    .update(readFileSync(product.journalDatabasePath(folder)))
    .digest('hex')

await scenario('missing executable: unavailable, nothing launched', async () => {
  const { owner } = newOwner()
  const port = await freePort()
  const status = await connected(owner, { port, program: path.join(root, 'absent') })
  expectState(status, 'unavailable', 'executable_missing')
  assert.equal(owner.store(), null)
  return status
})

await scenario('wrong version of the program: incompatible, never served', async () => {
  const { owner, folder } = newOwner()
  const { program, launches } = countedProgram(folder, '1.12.0')
  const status = await connected(owner, { port: await freePort(), program })
  expectState(status, 'incompatible', 'version_unsupported')
  assert.equal(launches(), 0)
  assert.equal(existsSync(path.join(folder, 'trajectdb/db')), false)
  return status
})

await scenario('wrong version already running: incompatible, no key sent to it', async () => {
  const { owner } = newOwner()
  const port = await freePort()
  const authorized = []
  await serveHttp(port, (request, response) => {
    authorized.push(request.headers.authorization !== undefined)
    response.end(
      request.url === '/metrics'
        ? 'trajectdb_build_info{version="1.12.0",git_sha="0"} 1\n'
        : '{"status":"ready","engine":"trajectdb"}'
    )
  })
  const status = await connected(owner, { port })
  expectState(status, 'incompatible', 'version_unsupported')
  assert(authorized.length > 0 && !authorized.includes(true))
  return status
})

await scenario('rejected credentials: unavailable, the other server keeps running', async () => {
  const { owner, folder } = newOwner()
  const port = await freePort()
  const other = newFolder('other')
  const keyFile = path.join(other, 'keys')
  writeFileSync(keyFile, `quirky_rw:${'0'.repeat(64)}\n`, { mode: 0o600 })
  const { child } = await startOwnServer(port, other, keyFile)
  const { program, launches } = countedProgram(folder)
  const status = await connected(owner, { port, program })
  expectState(status, 'unavailable', 'credentials_rejected')
  await owner.configure({ engine: 'none' })
  assert.equal(launches(), 0)
  assert.equal(child.exitCode, null)
  assert(await listening(port))
  return status
})

await scenario('a server without keys: refused as incompatible', async () => {
  const { owner } = newOwner()
  const port = await freePort()
  await startOwnServer(port, newFolder('open'), null)
  const status = await connected(owner, { port })
  expectState(status, 'incompatible', 'authentication_off')
  return status
})

await scenario('port conflict: unavailable, nothing launched', async () => {
  const { owner, folder } = newOwner()
  const port = await freePort()
  await serveHttp(port, (_request, response) => response.end('another program'))
  const { program, launches } = countedProgram(folder)
  const status = await connected(owner, { port, program })
  expectState(status, 'unavailable', 'port_conflict')
  assert.equal(launches(), 0)
  return status
})

await scenario(
  'a port held by a program that does not listen: unavailable, nothing launched',
  async () => {
    const { owner, folder } = newOwner()
    const port = await boundPort()
    const { program, launches } = countedProgram(folder)
    const status = await connected(owner, { port, program })
    // macOS leaves a connection to such a port unanswered, where Linux refuses it
    const reason = process.platform === 'darwin' ? 'request_timeout' : 'port_conflict'
    expectState(status, 'unavailable', reason)
    assert.equal(launches(), 0)
    return status
  }
)

await scenario('a port that never answers: status and chat writes do not wait', async () => {
  const { owner, folder } = newOwner()
  const port = await freePort()
  await serveHttp(port, () => {})
  const journal = openChatJournal(folder)
  await owner.configure({ engine: 'trajectdb', port, program: null, dataFolder: null })
  const from = performance.now()
  const status = await owner.status()
  const statusMs = milliseconds(from)
  for (let index = 0; index < 20; index += 1) {
    journal.append()
  }
  const statusAndWritesMs = milliseconds(from)
  assert.equal(status.state, 'connecting')
  assert.equal(owner.store(), null)
  assert.equal(journal.rows().length, 20)
  journal.close()
  const settled = await owner.check()
  expectState(settled, 'unavailable', 'request_timeout')
  const settledMs = milliseconds(from)
  assert(statusAndWritesMs < settledMs / 2, `${statusAndWritesMs} ms of ${settledMs} ms`)
  return { statusMs, statusAndWritesMs, settledMs }
})

await scenario('two clients and a second process: one launch', async () => {
  const { owner, folder } = newOwner()
  const { program, launches } = countedProgram(folder)
  const port = await freePort()
  await owner.configure({ engine: 'trajectdb', port, program, dataFolder: null })
  const [first, second] = await Promise.all([owner.check(), owner.check(), owner.status()])
  expectState(first, 'ready', null)
  assert.deepEqual(second, first)
  const other = await secondProcess(folder)
  other.child.disconnect()
  await other.exited
  expectState(other.status, 'unavailable', 'owned_elsewhere')
  expectState(await owner.check(), 'ready', null)
  assert.equal(launches(), 1)
  return { first, secondProcess: other.status, launches: launches() }
})

await scenario('quit and start again at once: the old server is gone first', async () => {
  const { owner, folder } = newOwner()
  const { program, launches } = countedProgram(folder)
  const port = await freePort()
  await connected(owner, { port, program })
  await owner.close()
  const quitting = await secondProcess(folder)
  expectState(quitting.status, 'ready', null)
  const { owner: next } = newOwner(folder)
  expectState(await next.check(), 'unavailable', 'owned_elsewhere')
  const from = performance.now()
  quitting.child.disconnect()
  await quitting.exited
  const quitMs = milliseconds(from)
  assert.equal(await listening(port), false)
  expectState(await next.check(), 'ready', null)
  assert.equal(launches(), 3)
  return { quitMs, readyAgainMs: milliseconds(from) }
})

await scenario('a quit cut short: a new owner replaces the dying server by itself', async () => {
  const { owner, folder } = newOwner()
  const { program, launches } = countedProgram(folder)
  const port = await freePort()
  await connected(owner, { port, program })
  await owner.store().accept([synthetic(1)])
  await owner.close()
  const quitting = await secondProcess(folder)
  expectState(quitting.status, 'ready', null)
  const from = performance.now()
  quitting.child.send('exit')
  await quitting.exited
  const { owner: next } = newOwner(folder)
  const first = await next.check()
  // Only status is asked from here, because it never starts a check of a store that says ready.
  await until(
    async () => (await next.status()).state === 'ready' && launches() === 3,
    'a new server runs',
    45_000
  )
  const { project, host } = synthetic(1).scope
  assert.deepEqual((await readAll(next.store(), { project, host })).events, [synthetic(1)])
  return { first, launches: launches(), replacedMs: milliseconds(from) }
})

await scenario('Quirky killed: its server stops and a new owner starts one', async () => {
  const { owner, folder } = newOwner()
  const { program, launches } = countedProgram(folder)
  const port = await freePort()
  await connected(owner, { port, program })
  await owner.close()
  const killed = await secondProcess(folder)
  expectState(killed.status, 'ready', null)
  const from = performance.now()
  killed.child.kill('SIGKILL')
  await until(async () => !(await listening(port)), 'the orphaned server stops')
  const serverGoneMs = milliseconds(from)
  // The dead process's lease has to go stale first.
  const { owner: next } = newOwner(folder)
  await until(async () => (await next.check()).state === 'ready', 'the lease is free', 30_000)
  assert.equal(launches(), 3)
  return { serverGoneMs, readyAgainMs: milliseconds(from) }
})

await scenario('write, scoped read, purge, empty read', async () => {
  const { owner } = newOwner()
  await connected(owner, { port: await freePort(), program: fetched.program })
  const store = owner.store()
  const kept = [synthetic(3, { run: 'run-b' }), synthetic(4, { project: 'project-b' })]
  const purged = [synthetic(1), synthetic(2)]
  const receipts = await store.accept([...purged, ...kept])
  assert(receipts.every(({ status }) => status === 'accepted'))
  const { host } = launch.scope
  const scopeA = { project: 'project-a', host, run: 'run-a' }
  assert.deepEqual((await readAll(store, scopeA)).events, purged)
  assert.deepEqual(await store.purge(scopeA), { purged: 2 })
  assert.deepEqual((await readAll(store, scopeA)).events, [])
  assert.deepEqual((await readAll(store, { project: 'project-a', host })).events, [kept[0]])
  assert.deepEqual((await readAll(store, { project: 'project-b', host })).events, [kept[1]])
  assert.equal((await store.coverage()).held, 2)
  return { written: 4, readBack: 2, purged: 2, readAfterPurge: 0, keptInOtherScopes: 2 }
})

await scenario('every contract scenario gives the same receipts, history and graph', async () => {
  const { owner } = newOwner()
  await connected(owner, { port: await freePort(), program: fetched.program })
  const store = owner.store()
  for (const { name, deliveries, receipts, graph } of TRAJECTORY_SCENARIOS) {
    const { project, host } = deliveries[0].scope
    const accepted = await store.accept(deliveries)
    assert.deepEqual(
      accepted.map(({ status }) => status),
      receipts,
      name
    )
    const { events } = await readAll(store, { project, host }, 3)
    assert.deepEqual(projectTrajectory(events), graph, name)
    const { missing, untracked } = await store.coverage()
    assert.deepEqual([missing, untracked], [[], 0], name)
    await store.purge({ project, host, run: null })
  }
  return { scenarios: TRAJECTORY_SCENARIOS.length }
})

await scenario('a revision that names another attempt replaces the old row', async () => {
  const { owner, folder } = newOwner()
  const port = await freePort()
  await connected(owner, { port, program: fetched.program })
  const store = owner.store()
  const first = synthetic(1)
  const second = { ...first, revision: 2, scope: { ...first.scope, attempt: 'attempt-late' } }
  const third = { ...first, revision: 3 }
  const { project, host } = first.scope
  await store.accept([first])
  assert.equal((await store.accept([second]))[0].status, 'revised')
  assert.deepEqual((await readAll(store, { project, host })).events, [second])
  assert.equal((await store.accept([first]))[0].status, 'superseded')

  // The row a write leaves when Quirky dies between storing a revision and deleting the old one.
  const dataFolder = path.join(folder, 'trajectdb')
  const key = await product.ensureApiKey(dataFolder)
  const client = product.createTrajectdbClient(port, key)
  await client.ingest(product.ingestPayload([{ event: first, position: 1 }]), 5_000)
  assert.equal((await store.accept([third]))[0].status, 'revised')
  assert.deepEqual((await readAll(store, { project, host })).events, [third])
})

await scenario('restart: events stay, cursors reset, nothing is stored twice', async () => {
  const { owner, folder } = newOwner()
  const { program, launches } = countedProgram(folder)
  await connected(owner, { port: await freePort(), program })
  const events = [1, 2, 3].map((index) => synthetic(index))
  const { project, host } = events[0].scope
  await owner.store().accept(events)
  const { cursor } = await readAll(owner.store(), { project, host })
  await owner.close()

  const { owner: next } = newOwner(folder)
  expectState(await next.check(), 'ready', null)
  const store = next.store()
  assert.equal((await store.history.read({ project, host, cursor })).status, 'reset')
  assert((await store.accept(events)).every(({ status }) => status === 'duplicate'))
  assert.deepEqual((await readAll(store, { project, host })).events, events)
  assert.deepEqual((await store.coverage()).missing, [])

  process.kill(serverPid(path.join(folder, 'trajectdb')), 'SIGKILL')
  await until(async () => (await next.status()).state !== 'ready', 'the exit is noticed')
  const stopped = await next.status()
  await until(async () => (await next.check()).state === 'ready', 'the server is back')
  assert.deepEqual((await readAll(next.store(), { project, host })).events, events)
  assert.equal(launches(), 3)
  return { afterKill: stopped, launches: launches() }
})

await scenario('your own server restarts: degraded, then ready with no loss', async () => {
  const { owner, folder } = newOwner()
  const port = await freePort()
  const dataFolder = path.join(folder, 'trajectdb')
  expectState(await connected(owner, { port }), 'unavailable', 'not_running')
  const own = await startOwnServer(port, dataFolder, product.apiKeyFile(dataFolder))
  expectState(await owner.check(), 'ready', null)
  const store = owner.store()
  await store.accept([synthetic(1)])
  await own.stop()
  await assert.rejects(store.accept([synthetic(2)]))
  expectState(await owner.status(), 'degraded', 'not_running')
  const again = await startOwnServer(port, dataFolder, product.apiKeyFile(dataFolder))
  assert.equal((await store.accept([synthetic(2)]))[0].status, 'accepted')
  expectState(await owner.status(), 'ready', null)

  // Nothing uses the store now, so only the owner itself can notice.
  await again.stop()
  await until(async () => (await owner.status()).state === 'degraded', 'the stop is noticed')
  expectState(await owner.status(), 'degraded', 'not_running')
  await startOwnServer(port, dataFolder, product.apiKeyFile(dataFolder))
  await until(async () => (await owner.status()).state === 'ready', 'the return is noticed')
  await owner.configure({ engine: 'none' })
  assert(await listening(port), 'Quirky stopped a server it did not start')
})

await scenario('disable: server gone, data and the chat journal untouched', async () => {
  const { owner, folder } = newOwner()
  const journal = openChatJournal(folder)
  journal.append()
  journal.append()
  const rows = journal.rows()
  journal.close()
  const digest = journalDigest(folder)
  const port = await freePort()
  await connected(owner, { port, program: fetched.program })
  await owner.store().accept([synthetic(1)])
  await owner.store().purge({ ...synthetic(1).scope, run: null })
  const status = await owner.configure({ engine: 'none' })
  expectState(status, 'disabled', null)
  assert.equal(owner.store(), null)
  assert.equal(await listening(port), false)
  assert.equal(journalDigest(folder), digest)
  const reopened = openChatJournal(folder)
  assert.deepEqual(reopened.rows(), rows)
  reopened.close()
  return { journalRows: rows.length, journalSha256Unchanged: true }
})

await scenario('at the event limit: new events are dropped, memory is measured', async () => {
  const { owner, folder } = newOwner()
  await connected(owner, { port: await freePort(), program: fetched.program })
  const store = owner.store()
  const batchMs = []
  let receipts = []
  let sent = 0
  while (!receipts.some(({ status }) => status === 'dropped')) {
    const batch = Array.from({ length: 256 }, (_, index) => synthetic(sent + index + 1))
    const from = performance.now()
    receipts = await store.accept(batch)
    batchMs.push(performance.now() - from)
    sent += batch.length
    assert(sent < 60_000, 'The limit was never reached')
  }
  const { held } = await store.coverage()
  const pid = serverPid(path.join(folder, 'trajectdb'))
  const rssKb = Number(execFileSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' }))
  batchMs.sort((a, b) => a - b)
  return {
    held,
    serverMemoryMb: Math.round(rssKb / 1024),
    batchP50Ms: Math.round(batchMs[Math.floor(batchMs.length / 2)]),
    batchMaxMs: Math.round(batchMs.at(-1))
  }
})

await scenario(
  'only the trajectoryStore methods, Observe and the quit paths import the store',
  async () => {
    const importers = await findStoreImporters()
    assert.deepEqual(importers, [
      'src/main/quirkyd/quirkyd-entry.ts -> trajectory-store-shutdown.ts',
      'src/main/runtime/rpc/methods/trajectory-store.ts -> trajectory-store-host.ts',
      'src/main/startup/main-process-quit.ts -> trajectory-store-shutdown.ts',
      'src/main/trace-observation/trace-observation-startup.ts -> trajectdb-trace-export.ts',
      'src/main/trace-observation/trace-observation-startup.ts -> trajectory-store-host.ts'
    ])
    return importers
  }
)

const failed = results.filter(({ passed }) => !passed).length
const { version, sourceCommit } = TRAJECTDB_RELEASE
const report = {
  trajectdb: { version, sourceCommit, archiveSha256: fetched.sha256 },
  platform: `${process.platform}-${process.arch}`,
  passed: results.length - failed,
  failed,
  scenarios: results
}
mkdirSync(path.dirname(path.resolve(reportFile)), { recursive: true })
writeFileSync(reportFile, `${JSON.stringify(report, null, 2)}\n`)
rmSync(root, { recursive: true, force: true })
console.log(`${report.passed} passed, ${failed} failed`)
process.exitCode = failed === 0 ? 0 : 1
