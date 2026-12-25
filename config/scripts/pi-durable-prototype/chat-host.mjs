import { fork } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import {
  cpSync,
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { mkdir, mkdtemp, readdir, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const REPOSITORY = fileURLToPath(new URL('../../..', import.meta.url))
const PLUGIN = join(REPOSITORY, 'plugins/pi-durable')
const WORKER = 'bin/pi-durable-worker.mjs'
const HOST_DATABASE = 'agent-session-journal.db'
const WAIT_MS = 30_000
/** Where the drilled worker can freeze before the shipped one is even loaded. */
export const BEFORE_OPENING = 'session:before-opening'
export const SESSION = 'session-owned'

/**
 * Runs the shipped worker, untouched, as the file `drill` says: frozen at a point, on a disk with
 * no room, slow to send an answer's last words, or as an older release. A real host starts it, so nothing else about the launch differs.
 */
const drilledEntry = (drill) => `import { appendFileSync, readFileSync } from 'node:fs'
const { version, fileBlocks, lastWordsLateMs, ...options } = JSON.parse(readFileSync(${JSON.stringify(drill)}, 'utf8'))
const [, , command, folder] = process.argv
if (command === '--version' && version) {
  console.log('Pi Durable worker ' + version)
  process.exit(0)
}
if (command === 'session' && fileBlocks && !process.env.HAS_FILE_LIMIT) {
  process.execve(
    '/bin/sh',
    ['sh', '-c', 'ulimit -f "$1"; shift; exec "$@"', 'sh', String(fileBlocks), process.execPath, ...process.argv.slice(1)],
    { ...process.env, HAS_FILE_LIMIT: '1' }
  )
}
if (command === 'session' && options.hold?.point === ${JSON.stringify(BEFORE_OPENING)}) {
  const held = { kind: 'held', point: options.hold.point, pid: process.pid }
  appendFileSync(folder + '/calls.jsonl', JSON.stringify(held) + '\\n')
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)
}
if (command === 'session' && lastWordsLateMs) {
  const write = process.stdout.write.bind(process.stdout)
  let isLate = false
  process.stdout.write = (line) => {
    isLate ||= line.includes('"cut":true')
    return isLate ? Boolean(setTimeout(write, lastWordsLateMs, line)) : write(line)
  }
}
if (command === 'session') {
  process.argv.push('--drill', JSON.stringify(options))
}
await import('./shipped-worker.mjs')
`

const isRunning = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const readLines = (path) =>
  existsSync(path)
    ? readFileSync(path, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : []

export async function eventually(read, check, what, waitMs = WAIT_MS) {
  const deadline = Date.now() + waitMs
  let last
  while (Date.now() < deadline) {
    last = await read()
    if (check(last)) {
      return last
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error(`Timed out waiting for ${what}; the last thing seen was ${JSON.stringify(last)}`)
}

/** The host's own sources as one file, because every case starts several hosts. */
async function bundleHost(folder) {
  symlinkSync(join(REPOSITORY, 'node_modules'), join(folder, 'node_modules'))
  // CommonJS, as the app's own main bundle is: several packages it loads have no module form.
  const outfile = join(folder, 'chat-host-process.cjs')
  await build({
    entryPoints: [fileURLToPath(new URL('./chat-host-process.mjs', import.meta.url))],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    define: { 'import.meta.url': 'bundleUrl', 'import.meta.dirname': '__dirname' },
    banner: { js: "const bundleUrl = require('node:url').pathToFileURL(__filename).href" },
    conditions: ['quirky-source'],
    logLevel: 'error',
    plugins: [
      {
        name: 'installed-packages',
        setup: ({ onResolve }) =>
          onResolve({ filter: /^[^./]/ }, ({ path, kind }) =>
            kind === 'entry-point' || path.startsWith('@quirky/') ? null : { path, external: true }
          )
      }
    ]
  })
  return outfile
}

export async function openChatHosts() {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'pi-durable-ownership-'))
  const home = join(root, 'home')
  await mkdir(home)
  const entry = await bundleHost(root)
  const stops = []
  return {
    newProfile: async () => {
      const profile = await createProfile(await mkdtemp(join(root, 'profile-')), { entry, home })
      stops.push(profile.stopEverything)
      return profile
    },
    async close() {
      await Promise.all(stops.map((stop) => stop()))
      await rm(root, { recursive: true, force: true })
    }
  }
}

/** One data folder, the hosts that open it, and what its worker really did. */
async function createProfile(directory, { entry, home }) {
  const plugin = join(directory, 'plugin')
  cpSync(PLUGIN, plugin, {
    recursive: true,
    filter: (source) => basename(source) !== 'node_modules'
  })
  renameSync(join(plugin, WORKER), join(plugin, 'bin/shipped-worker.mjs'))
  const drill = join(directory, 'drill.json')
  writeFileSync(join(plugin, WORKER), drilledEntry(drill), { mode: 0o755 })
  const hosts = new Set()
  /** What every worker started from now on is asked to do. */
  const drillWorkers = (options = {}) =>
    writeFileSync(drill, JSON.stringify({ model: { tokensPerSecond: 200 }, ...options }))
  drillWorkers()
  const chats = join(directory, 'data', 'pi-durable-sessions', SESSION)
  const folder = async () => {
    const [conversation] = existsSync(chats) ? await readdir(chats) : []
    return conversation ? join(chats, conversation) : null
  }
  const inFolder = async (name) => {
    const found = await folder()
    return found && join(found, name)
  }
  const calls = async () => {
    const path = await inFolder('calls.jsonl')
    return path ? readLines(path) : []
  }
  const workerProcess = async () => {
    const path = await inFolder('worker-process.json')
    return path && existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null
  }

  const endWorker = async () => {
    const { pid } = (await workerProcess()) ?? {}
    if (pid && isRunning(pid)) {
      process.kill(pid, 'SIGKILL')
      await eventually(
        () => isRunning(pid),
        (isStillThere) => !isStillThere,
        'a killed worker to end'
      )
    }
  }
  const database = (path, read) => {
    const opened = new DatabaseSync(path)
    try {
      opened.exec('PRAGMA busy_timeout = 5000')
      return read(opened)
    } finally {
      opened.close()
    }
  }
  const hostDatabase = (use) => database(join(directory, 'data', HOST_DATABASE), use)
  const names = new Map()
  /** A message's id is made up by whoever sends it; the cases call theirs by name. */
  const idOf = (name) => {
    const id = names.get(name) ?? `${Date.now()}-${randomBytes(16).toString('hex')}`
    names.set(name, id)
    return id
  }

  return {
    drillWorkers,
    folder,
    calls,
    workerProcess,
    isRunning,
    schedule: async () => {
      const path = await inFolder('schedule.json')
      return path && existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null
    },
    /** Opens the worker's database. */
    database: async (use) => database(await inFolder('session.sqlite'), use),
    /** Where the host counts what its approved models cost. */
    spendingRecord: () => {
      const data = join(directory, 'data')
      const names = readdirSync(data, { recursive: true, encoding: 'utf8' })
      return join(
        data,
        names.find((name) => basename(name) === 'spend.db')
      )
    },
    lease: () =>
      hostDatabase(
        (opened) =>
          JSON.parse(
            opened
              .prepare('SELECT record_json FROM agent_session_records WHERE session_id = ?')
              .get(SESSION).record_json
          ).lease
      ),
    expireLease: () =>
      hostDatabase((opened) =>
        opened
          .prepare(
            "UPDATE agent_session_records SET record_json = json_set(record_json, '$.lease.leaseDeadlineAt', 1)"
          )
          .run()
      ),
    /** Keeps every host from saving to its journal until the returned function is called. */
    lockJournal() {
      const holder = new DatabaseSync(join(directory, 'data', HOST_DATABASE))
      holder.exec('BEGIN IMMEDIATE')
      return () => holder.close()
    },
    journalRows: () =>
      hostDatabase((opened) =>
        opened.prepare('SELECT count(*) AS rows, max(seq) AS last FROM journal_rows').get()
      ),
    nameOf: (id) => [...names].find(([, value]) => value === id)?.[0],
    /** Waits until the worker froze at `point`, and answers with its process id. */
    frozenAt: async (point, after = 0) =>
      (
        await eventually(
          async () =>
            (await calls()).filter((call) => call.kind === 'held' && call.point === point),
          (held) => held.length > after,
          `the worker to reach ${point}`
        )
      ).at(-1).pid,
    startHost: async () => {
      const host = await startHost(entry, directory, home, idOf)
      hosts.add(host)
      return host
    },
    endWorker,
    /** Repeats the host's idle check, as its own timer does, until that has ended the worker. */
    async restWorker(host) {
      const { pid } = await workerProcess()
      await eventually(
        async () => {
          await host.ask('sweepIdle')
          return isRunning(pid)
        },
        (isStillThere) => !isStillThere,
        'the idle check to end the worker'
      )
    },
    async stopEverything() {
      await Promise.all([...hosts].map((host) => host.kill()))
      await endWorker()
    }
  }
}

async function startHost(entry, directory, home, idOf) {
  const child = fork(entry, [directory], {
    cwd: dirname(entry),
    // Nothing here may find, or answer with, an agent this computer is signed in to.
    env: { HOME: home, TMPDIR: tmpdir(), PATH: '/usr/bin:/bin', NODE_NO_WARNINGS: '1' },
    execArgv: [],
    stdio: ['ignore', 'pipe', 'pipe', 'ipc']
  })
  const pending = new Map()
  let nextId = 1
  let output = ''
  const keep = (chunk) => {
    output = `${output}${chunk}`.slice(-8_000)
  }
  child.stdout.on('data', keep)
  child.stderr.on('data', keep)
  const ready = Promise.withResolvers()
  const exited = new Promise((resolve) => {
    child.once('exit', (code, signal) => {
      const gone = new Error(`The host exited (${signal ?? code}): ${output}`)
      ready.reject(gone)
      pending.forEach(({ reject }) => reject(gone))
      pending.clear()
      resolve({ code, signal })
    })
  })
  child.on('message', (message) => {
    if (message.ready) {
      ready.resolve()
      return
    }
    const waiting = pending.get(message.id)
    pending.delete(message.id)
    if ('error' in message) {
      waiting?.reject(new Error(`${message.error}\n${output}`))
    } else {
      waiting?.resolve(message.result)
    }
  })
  await ready.promise
  const ask = (command, input) =>
    new Promise((resolve, reject) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        reject(new Error('The host has exited'))
        return
      }
      const id = nextId++
      pending.set(id, { resolve, reject })
      child.send({ id, command, input })
    })
  const read = () => ask('read', { session: SESSION })
  return {
    pid: child.pid,
    ask,
    read,
    output: () => output,
    send: (text, name, isPersons = false) =>
      ask('send', { session: SESSION, text, isPersons, ...(name ? { id: idOf(name) } : {}) }),
    until: (check, what, waitMs) =>
      eventually(read, (chat) => chat !== null && check(chat), what, waitMs),
    /** Approves the plugin the first time and opens the chat every case uses. */
    async openChat() {
      await eventually(
        () => ask('approve'),
        (isApproved) => isApproved,
        'the plugin to be approved'
      )
      const worktree = await ask('createWorkspace')
      const created = await ask('create', { session: SESSION, worktree })
      // Settings are saved a moment later, and a case may kill this host before that.
      await ask('saveSettings')
      return created
    },
    /** What a client that connects does first: it asks for the chats, and that builds them. */
    async connect() {
      await eventually(
        () => ask('isRegistered'),
        (isRegistered) => isRegistered,
        'the approved agent to register'
      )
      await ask('openChats')
    },
    signal: (name) => child.kill(name),
    async quit() {
      const asked = ask('quit').catch((error) => {
        if (child.exitCode === null && child.signalCode === null) {
          throw error
        }
      })
      await Promise.race([asked, exited])
      return exited
    },
    kill() {
      child.kill('SIGKILL')
      return exited
    }
  }
}
